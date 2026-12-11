"""Read a verified WPN move and preview its typed Tandem action. Never sends."""
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime
from uuid import UUID

from publish_tandem_saved_event import PACIFIC, ascii_source_link, get_event, instant, prepare
from supabase_typed_rpc import psql_rows_or_raise, resolve_database_url, run_psql


def envelope_for(body: dict) -> dict:
    identity = f"{body['action_id']}:{body['state_revision']}"
    return {
        "message_id": "podhop-action-" + hashlib.sha256(identity.encode("utf-8")).hexdigest(),
        "body": json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=True),
    }


def prepare_move(row: dict, event: dict, now: datetime) -> dict | None:
    revision = int(row["revision"])
    if revision <= 0:
        raise ValueError("Invalid verified move revision")
    old, new = instant(row["before_start"]), instant(row["after_start"])
    verified_at = instant(row["verified_at"])
    occurrence = row["occurrence_id"]
    source_revision = f"wpn:{row['wpn_event_id']}:move:{revision}"
    existing_packet = {
        "occurrence_id": occurrence, "kind": "move",
        "before": old.isoformat(), "after": new.isoformat(), "source_url": row["source_url"],
        "source_revision": source_revision, "verified_at": verified_at.isoformat(),
    }
    if new <= now or not event.get("title") or not prepare(existing_packet, event, now):
        return None
    body = {
        "contract": "podhop.owner-action.v1",
        "action_id": f"podhop:occurrence:{occurrence}:schedule",
        "state_revision": revision,
        "attention_revision": revision,
        "status": "active",
        "title": event["title"],
        "action": f"Check your plans: moved from {old:%b %d, %I:%M %p} to {new:%b %d, %I:%M %p} Pacific.",
        "action_until": new.isoformat(),
        "source_ref": ascii_source_link(row["source_url"]),
        "source_revision": source_revision,
        "verified_at": verified_at.isoformat(),
    }
    return envelope_for(body)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True, type=int)
    parser.add_argument("--owner", required=True, type=UUID)
    args = parser.parse_args()
    if args.revision <= 0:
        parser.error("--revision must be positive")
    db = resolve_database_url(None)
    if not db:
        parser.error("The documented PodHop database connection is required")
    rows = psql_rows_or_raise(run_psql(f"""
      select move.revision, move.occurrence_id, move.wpn_event_id, move.source_url,
             move.before_start, move.after_start, move.verified_at
      from podhop_internal.verified_wpn_schedule_moves move
      where move.revision = {args.revision}
        and not exists (
          select 1 from podhop_internal.verified_wpn_schedule_moves newer
          where newer.occurrence_id = move.occurrence_id and newer.revision > move.revision
        )
    """, db))
    if not rows:
        parser.error("No current verified move at that revision")
    row = rows[0]
    event = get_event(db, str(args.owner), row["occurrence_id"], row["source_url"])
    envelope = prepare_move(row, event, datetime.now(PACIFIC))
    print(json.dumps(envelope or {"eligible": False}, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
