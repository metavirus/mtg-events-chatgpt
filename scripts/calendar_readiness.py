"""Read-only calendar delivery check; no crawler or promotion side effects."""

from refresh_wpn_cache import query_rows


def snapshot(cache_id="los-alamitos-25mi"):
    rows = query_rows("""
        select c.retrieved_at, left(c.content_sha256,12) as fingerprint,
               round(extract(epoch from now()-c.retrieved_at)/3600,1) as age_hours,
               r.id as run_id, r.run_status, r.presentation_status,
               (select count(*) from public.event_observations o
                where o.ingest_run_id=r.id and o.reconcile_state='bound'
                  and not exists (
                    select 1 from public.event_source_bindings b
                    join public.event_occurrences e on e.id=b.occurrence_id
                    where b.source_family=o.source_family
                      and b.upstream_event_id=o.upstream_event_id
                  )) as missing_dates
        from public.wpn_snapshot_cache c
        left join lateral (
            select id, run_status, presentation_status
            from public.event_ingest_runs
            where source_family='wpn' and run_mode='live'
              and input_fingerprint=c.content_sha256
            order by started_at desc, id desc limit 1
        ) r on true
        where c.id='""" + cache_id.replace("'", "''") + "'")
    if len(rows) != 1:
        raise SystemExit("Wizards snapshot missing")
    return rows[0]


def verify(row, expected_id=None):
    if expected_id is not None and row["run_id"] != expected_id:
        raise SystemExit("Wizards snapshot changed; reconcile the current fingerprint before retrying")
    if row["run_status"] != "reconciled" or row["presentation_status"] not in ("published", "quiet"):
        raise SystemExit(f"Wizards {row['fingerprint']}: {row['run_status'] or 'not staged'} / "
                         f"{row['presentation_status'] or 'not published'}")
    if int(row["missing_dates"]):
        raise SystemExit(f"Wizards {row['fingerprint']}: {row['missing_dates']} bound listings without dates")


if __name__ == "__main__":
    row = snapshot()
    verify(row)
    print(f"Wizards {row['fingerprint']} reconciled ({row['presentation_status']}); snapshot {row['age_hours']}h old")
    if float(row["age_hours"]) >= 24:
        print("Check the scheduled refresh; snapshot is at least 24 hours old.")
    # Private operator diagnostic only. Do not fail Wizards for an unrelated review.
    review = query_rows("""
        select count(*) as dated,
               count(*) filter(where not (details ? 'candidateFacts')) as legacy
        from public.coordination_items
        where origin='automation' and target='codex' and status='ready_for_review'
          and details->>'inboxKind'='discord_interpretation'
          and details->>'kind'='dated_event'
    """)[0]
    print(f"Discord dated reviews: {review['dated']} ({review['legacy']} without structured facts)")
