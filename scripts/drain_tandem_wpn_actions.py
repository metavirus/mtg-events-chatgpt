"""Poll the PodHop WPN move outbox; publish only on an enrolled Linux worker."""
from __future__ import annotations

import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import stat
import subprocess
from uuid import UUID

from prepare_tandem_wpn_action import prepare_move
from publish_tandem_saved_event import PACIFIC, get_event
from supabase_typed_rpc import psql_rows_or_raise, resolve_database_url, run_psql


def recent_moves(db):
    return psql_rows_or_raise(run_psql("""
      select move.revision, move.occurrence_id, move.wpn_event_id, move.source_url,
             move.before_start, move.after_start, move.verified_at
      from podhop_internal.verified_wpn_schedule_moves move
      where move.verified_at >= now() - interval '48 hours' and move.after_start > now()
        and not exists (
          select 1 from podhop_internal.verified_wpn_schedule_moves newer
          where newer.occurrence_id = move.occurrence_id and newer.revision > move.revision
        )
      order by move.revision
    """, db))


def read_candidates(db, owner, now):
    rows = recent_moves(db)
    return len(rows), [
        packet for row in rows
        if (packet := prepare_move(row, get_event(db, owner, row["occurrence_id"], row["source_url"]), now))
    ]


def read_scoped_candidates(db, now):
    rows = psql_rows_or_raise(run_psql("select * from podhop_internal.poll_wpn_owner_moves();", db))
    return len(rows), [packet for row in rows if (packet := prepare_move(row, row, now))]


def deliver(candidates, state, save, send):
    # Only retry eligible, current IDs. A stale unresolved send is retained in
    # the ledger but never replayed after it ceases to be actionable.
    counts = dict(accepted=0, already_accepted=0, uncertain=0)
    for packet in candidates:
        key = packet["message_id"]
        if key in state and state[key]["accepted"]:
            counts["already_accepted"] += 1
            continue
        if key not in state:
            state[key] = {"envelope": dict(packet), "accepted": False}
            save(state)
        # Title or presentation edits must not mutate a packet after a send.
        try:
            send(state[key]["envelope"])
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            counts["uncertain"] += 1
            continue
        state[key]["accepted"] = True
        save(state)
        counts["accepted"] += 1
    return counts


def atomic_save(path, state):
    temporary = path.with_name(path.name + ".tmp")
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(state, stream, ensure_ascii=True, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def send_local(envelope):
    response = subprocess.run([
        "curl", "--fail-with-body", "-sS", "--max-time", "20",
        "--unix-socket", "/var/tmp/tandem-channel/channel.sock",
        "-H", "X-Tandem-Channel:1", "-H", "X-Tandem-Project:events",
        "-H", "Content-Type:application/json", "--data-binary", "@-",
        "http://localhost/v1/send",
    ], input=json.dumps(envelope | {"recipient": "tandem"}, ensure_ascii=True),
       text=True, capture_output=True, timeout=25)
    if response.returncode or json.loads(response.stdout).get("published") is not True:
        raise RuntimeError("Tandem did not confirm delivery")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--send", action="store_true")
    parser.add_argument("--scoped", action="store_true", help="Use the owner-bound database login")
    parser.add_argument("--state", type=Path, help="Ledger in an existing worker-owned 0700 directory")
    args = parser.parse_args()
    db = resolve_database_url(None)
    if not db:
        parser.error("A PodHop database connection is required")
    owner = os.environ.get("PODHOP_TANDEM_OWNER_ID")
    if args.scoped:
        read = lambda: read_scoped_candidates(db, datetime.now(PACIFIC))
    elif not owner:
        # The zero-move path needs no owner data and cannot produce a notice.
        rows = recent_moves(db)
        if rows or args.send:
            parser.error("An enrolled PodHop owner binding is required")
        print(json.dumps({"current_moves": 0, "eligible": 0, "sent": 0}))
        return 0
    else:
        owner = str(UUID(owner))
        read = lambda: read_candidates(db, owner, datetime.now(PACIFIC))
    if not args.send:
        scanned, eligible = read()
        print(json.dumps({"current_moves": scanned, "eligible": len(eligible), "sent": 0}))
        return 0

    if os.name != "posix" or args.state is None or not args.scoped:
        parser.error("--send requires the enrolled Linux worker, --scoped and --state")
    import fcntl
    state_path = args.state.absolute()
    parent = state_path.parent
    if parent.is_symlink() or parent.stat().st_uid != os.getuid() or parent.stat().st_mode & 0o077:
        parser.error("State directory must be private and owned by the runner")
    if state_path.is_symlink() or (state_path.exists() and (
        not stat.S_ISREG(state_path.stat().st_mode) or state_path.stat().st_uid != os.getuid()
        or state_path.stat().st_mode & 0o077
    )):
        parser.error("Existing state must be a private regular ledger")
    lock_fd = os.open(state_path.with_name(state_path.name + ".lock"),
                      os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # A previous process can have died before the atomic replacement.
        # Only the locked private temporary file is abandoned; retain the ledger.
        state_path.with_name(state_path.name + ".tmp").unlink(missing_ok=True)
        state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
        scanned, eligible = read()
        counts = deliver(eligible, state, lambda updated: atomic_save(state_path, updated), send_local)
        print(json.dumps(dict(current_moves=scanned, eligible=len(eligible), **counts)))
        return int(bool(counts["uncertain"]))


if __name__ == "__main__":
    raise SystemExit(main())
