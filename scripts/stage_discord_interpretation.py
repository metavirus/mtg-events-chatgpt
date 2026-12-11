"""Queue newly observed, minimized Discord excerpts; print counts only."""
import json
import sys

from supabase_typed_rpc import psql_rows_or_raise, resolve_database_url, run_psql, sql_literal


def main():
    jobs = json.load(sys.stdin)
    if not jobs:
        print(0)
        return
    db = resolve_database_url(None)
    if not db:
        raise RuntimeError("PodHop database connection not configured")
    total = 0
    for first in range(0, len(jobs), 25):
        payload = sql_literal(json.dumps(jobs[first:first + 25], ensure_ascii=True))
        rows = psql_rows_or_raise(run_psql(f"""
          with inserted as (
            insert into podhop_internal.discord_interpretation_queue
               (key,source_url,excerpt,observed_at,entity_type,entity_id)
            select key,source_url,excerpt,observed_at,entity_type,entity_id
            from jsonb_to_recordset({payload}::jsonb) j(
              key text,source_url text,excerpt text,observed_at timestamptz,entity_type text,entity_id text
            ) on conflict (key) do nothing returning 1
          ) select count(*) as queued from inserted;
        """, db))
        total += int(rows[0]["queued"])
    print(total)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Discord interpretation queue write was not confirmed.", file=sys.stderr)
        raise SystemExit(1)
