"""Publish one reviewed PodHop change through the enrolled Events FYI route."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import quote, urlsplit, urlunsplit
from uuid import UUID
from zoneinfo import ZoneInfo

import idna

from supabase_typed_rpc import psql_rows_or_raise, resolve_database_url, run_psql, sql_literal


PACIFIC = ZoneInfo("America/Los_Angeles")
SEND = (
    "curl --fail-with-body -sS --max-time 20 --unix-socket /var/tmp/tandem-channel/channel.sock "
    "-H X-Tandem-Channel:1 -H X-Tandem-Project:events -H Content-Type:application/json "
    "--data-binary @- http://localhost/v1/send"
)
SMOKE = {
    "message_id": "events-saved-event-synthetic-receipt-ascii-v2",
    "body": "[SYNTHETIC TEST - DO NOT ALERT] PodHop saved-event publisher transport proof. "
    "No real event, plan, or requested action. Inbox receipt only.",
}


def instant(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    if parsed.utcoffset() is None:
        raise ValueError("Timestamps must include their UTC offset")
    return parsed.astimezone(PACIFIC)


def ascii_source_link(raw_url: str) -> str:
    source = urlsplit(raw_url)
    if source.scheme != "https" or not source.hostname or source.username is not None or source.password is not None or source.query or source.fragment:
        raise ValueError("Use a clean HTTPS source permalink with no query or fragment")
    host = source.netloc
    if not host.isascii():
        host = idna.encode(source.hostname, uts46=True).decode("ascii")
        if source.port is not None:
            host += f":{source.port}"
    # Encode only the display link. The reviewed permalink remains the exact
    # Supabase lookup value and is part of the stable message identity.
    path = quote(source.path, safe="/%:@!$&'()*+,;=")
    return urlunsplit((source.scheme, host, path, "", ""))


def get_event(database_url: str, owner: str, event_id: str, source: str) -> dict:
    owner_sql = sql_literal(str(UUID(owner)))
    id_sql, source_sql = sql_literal(event_id), sql_literal(source)
    sql = f"""
      SELECT o.id, e.title, o.occurrence_date, o.start_time, o.occurrence_status, o.evidence_state,
             (p.entity_id IS NOT NULL) AS saved,
             EXISTS (
               SELECT 1 FROM public.event_sources s
               WHERE s.occurrence_id = o.id AND s.source_url = {source_sql}
               UNION ALL
               SELECT 1 FROM public.event_source_bindings b
               JOIN public.event_observations a ON a.id = b.observation_id
               WHERE b.occurrence_id = o.id AND b.match_confidence IN ('high', 'exact')
                 AND a.extraction_confidence IN ('high', 'exact') AND a.source_url = {source_sql}
             ) AS sourced
      FROM public.event_occurrences o
      JOIN public.event_series e ON e.id = o.series_id
      LEFT JOIN LATERAL (
        SELECT p.entity_id
        FROM public.entity_preferences p
        WHERE p.user_id = {owner_sql}::uuid AND (
          (p.entity_type = 'event_occurrence' AND p.entity_id = o.id AND
            (p.is_favorite OR p.planning_state = 'interested'))
          OR (p.entity_type = 'event_series' AND p.entity_id = o.series_id AND p.is_favorite)
        )
        LIMIT 1
      ) p ON true
      WHERE o.id = {id_sql}
        AND NOT EXISTS (
          SELECT 1 FROM public.entity_preferences p
          WHERE p.user_id = {owner_sql}::uuid
            AND ((p.entity_type = 'event_occurrence' AND p.entity_id = o.id)
              OR (p.entity_type = 'event_series' AND p.entity_id = o.series_id))
            AND (p.visibility_preference <> 'normal' OR p.rating = 1 OR p.planning_state = 'skipped')
        )
    """
    rows = psql_rows_or_raise(run_psql(sql, database_url))
    return rows[0] if rows else {}


def prepare(packet: dict, event: dict, now: datetime) -> dict | None:
    if event.get("saved") != "t" or event.get("sourced") != "t" or event.get("id") != packet["occurrence_id"]:
        return None
    if event.get("evidence_state") not in {"single_source", "corroborated"}:
        return None
    source_link = ascii_source_link(packet["source_url"])
    kind = packet["kind"]
    before, after = packet["before"], packet["after"]
    effective = instant(packet["verified_at"])
    if not now - timedelta(hours=48) <= effective <= now:
        return None
    day = date.fromisoformat(event["occurrence_date"])
    if kind == "cancellation":
        if (before, after) != ("confirmed", "cancelled") or event["occurrence_status"] != "cancelled" or not now.date() <= day <= now.date() + timedelta(days=30):
            return None
        change = f"Canceled: {day:%b %d}"
    elif kind == "move":
        old, new = instant(before), instant(after)
        if event["occurrence_status"] not in {"confirmed", "moved"} or max(old, new) <= now or min(old, new) > now + timedelta(days=30):
            return None
        if new.date() != day or new.strftime("%H:%M") != (event.get("start_time") or "")[:5]:
            return None
        if old.date() == new.date() and abs(new - old) < timedelta(minutes=30):
            return None
        change = f"Moved: {old:%b %d %I:%M %p} to {new:%b %d %I:%M %p} Pacific"
    elif kind == "signup_deadline":
        old, new = instant(before), instant(after)
        if event["occurrence_status"] != "confirmed" or not now.date() <= day or not now < new < old or new > now + timedelta(days=3) or new.date() > day:
            return None
        change = f"Signup now closes {new:%b %d %I:%M %p} Pacific (was {old:%b %d %I:%M %p})"
    else:
        raise ValueError("Unsupported change kind")
    revision = packet["source_revision"]
    if not isinstance(revision, str) or not revision.strip() or len(revision) > 200:
        raise ValueError("Use a stable source revision, not the run time")
    identity = [event["id"], kind, packet["source_url"], revision]
    digest = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()
    return {
        "message_id": f"events-saved-change-{digest}",
        "body": f"Saved event: {event['id']}\n{change}\nSource: {source_link}",
    }


def publish(envelope: dict) -> None:
    if not envelope["body"].isascii():
        raise ValueError("Tandem transport cannot yet publish this exact non-ASCII body; retain the reviewed packet")
    peer = os.environ.get("PODHOP_TANDEM_SSH_TARGET")
    if not peer or peer.startswith("-") or any(c.isspace() for c in peer):
        raise ValueError("Set PODHOP_TANDEM_SSH_TARGET to an enrolled SSH alias or user@host")
    ssh = ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=8"]
    if identity := os.environ.get("PODHOP_TANDEM_SSH_IDENTITY"):
        ssh += ["-o", "IdentitiesOnly=yes", "-i", identity]
    wire = json.dumps(envelope, ensure_ascii=True).encode("ascii")
    result = subprocess.run([*ssh, peer, SEND], input=wire, capture_output=True, timeout=35)
    if result.returncode:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        response = result.stdout.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"Tandem delivery not confirmed: {detail} {response[:300]}".strip())
    if json.loads(result.stdout).get("published") is not True:
        raise RuntimeError("Tandem delivery not confirmed; retry only with the same immutable packet")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--reviewed-change", type=Path)
    mode.add_argument("--synthetic-receipt", action="store_true")
    parser.add_argument("--publish", action="store_true", help="Without this, only preview eligible envelope")
    args = parser.parse_args()
    if args.synthetic_receipt:
        envelope = SMOKE
    else:
        packet = json.loads(args.reviewed_change.read_text(encoding="utf-8"))
        if set(packet) != {"occurrence_id", "kind", "before", "after", "source_url", "source_revision", "verified_at"}:
            parser.error("Reviewed change packet has missing or unexpected fields")
        database_url = resolve_database_url(None)
        owner = os.environ.get("PODHOP_TANDEM_OWNER_ID")
        if not database_url or not owner:
            parser.error("Configure the Supabase read path and PODHOP_TANDEM_OWNER_ID")
        event = get_event(database_url, owner, packet["occurrence_id"], packet["source_url"])
        envelope = prepare(packet, event, datetime.now(PACIFIC))
    if envelope is None:
        print("No eligible verified saved-event change; no message sent.")
    elif args.publish:
        publish(envelope)
        print(f"Tandem accepted {envelope['message_id']}")
    else:
        print(json.dumps(envelope, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
