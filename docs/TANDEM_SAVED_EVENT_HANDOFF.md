# PodHop → Tandem: urgent saved-event changes

PodHop owns event facts and personal saves. Tandem receives an FYI only for a
recent, verified change to a saved dated occurrence: cancellation, a day change
or a start shift of at least 30 minutes, or a signup deadline moved earlier
within three days. These are initial handoff thresholds, not event-ingest rules.
Routine discoveries and unconfirmed changes stay in PodHop.

## Publish after verifying the source

Use an enrolled SSH profile for PodHop (`events`). Configure
`PODHOP_TANDEM_SSH_TARGET` and, if the profile needs it,
`PODHOP_TANDEM_SSH_IDENTITY`. Set `PODHOP_TANDEM_OWNER_ID` to the single
authorized PodHop account UUID outside Git. Use the documented Supabase
connection configuration; no credentials go into the packet.

Supply a small reviewed JSON packet with exactly `occurrence_id`, `kind`,
`before`, `after`, `source_url`, `source_revision`, and `verified_at`.
Use `cancellation` with `confirmed` → `cancelled`, or `move` or
`signup_deadline` with offset-bearing ISO timestamps. Set `verified_at` to
the actual review time with an offset. Use the source revision for the
accepted change; never use the survey run time or a corroborating post to
republish the same decision. Use a clean HTTPS permalink already linked to
the occurrence. Confirm the original and revised time or signup deadline
against the source before making the packet. A raw Discord/social signal is
not a reviewed packet. This release has no automatic producer for packets.

```powershell
.\.venv\Scripts\python.exe scripts/publish_tandem_saved_event.py --reviewed-change work/verified-change.json
.\.venv\Scripts\python.exe scripts/publish_tandem_saved_event.py --reviewed-change work/verified-change.json --publish
```

The publisher checks the current occurrence, source and owner's saved state
in one targeted read. A venue favorite is not an event save. Signed-in
interest on a canonical dated occurrence uses its stable occurrence ID.
Existing device-only interest is not silently backfilled: toggle it again
while signed in if it should participate. Projected dates without an
occurrence ID remain local.

Keep the original packet unchanged until delivery is resolved. Tandem's
`/v1/send` deduplicates an identical replay by ID, and rejects conflicting
reuse. If delivery is uncertain, reconcile the ID with Tandem or retry the
same packet while the change is still relevant. A publisher response is not
a recipient processing receipt or proof of a user notification.

## Operational proof and release boundary

- Synthetic no-alert smoke: `--synthetic-receipt --publish`. Fixed ID:
  `events-saved-event-synthetic-receipt-v1`. On November 30 the enrolled
  Windows account could read the Events inbox; two identical sends returned
  HTTP 503, `Database operation failed`. No delivery or processing receipt
  verified. Leave unattended delivery off until the route owner confirms a
  receipt for this ID and the replay is verified.
- Normal Windows Supabase account: `supabase migration list --linked`
  connected. It reported 26 local migration versions absent from remote
  history, from `20260809160333` to `20260906211131`, and zero remote-only
  versions. The live schedule-move function and daily-agent-status table
  already exist despite absent history. Compare the actual definitions
  before repairing history or applying pending SQL; do not blindly run
  `supabase db push`. The existing personal `planning_state` column is live.
  This feature needs no schema change.
