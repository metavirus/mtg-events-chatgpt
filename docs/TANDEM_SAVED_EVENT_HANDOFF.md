# PodHop → Tandem: saved-event changes

December 14: Tandem's owner-alert service invokes the scoped WPN move
worker (Wants and After verified). The latest checked poll had no eligible
move. The manual FYI procedure below is separate; its historical transport
tests do not establish phone delivery.

PodHop owns event facts and personal saves. Tandem receives an FYI only for a
recent, verified change to a saved dated occurrence: cancellation, a day change
or a start shift of at least 30 minutes, or a signup deadline moved earlier
within three days. These are initial handoff thresholds, not event-ingest rules.
Routine discoveries and unconfirmed changes stay in PodHop.

## Manual FYI after verifying the source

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
not a reviewed packet. Use the existing coordination intake for leads and
review, then publish from the reviewed packet only after the relevant
canonical change is confirmed. This FYI path has no automatic packet producer.

For a changed bound event, the review entry point is
`promote_event_ingest_run(...)` → `reconcile_existing_event_lifecycle(...)` →
the Supabase `coordination_items` inbox for Codex (`details.inboxKind =
event_lifecycle_review`). Start with `schedule_changed_review` or
`upstream_status_review`; `wpn_disappeared_twice` is only an at-risk lead.
Use the bound occurrence ID, original and observed schedule, and source from
the review. Independently verify an explicit cancellation or signup change;
do not infer either from a missing listing. Publish only once the canonical
read agrees with the reviewed change where the app stores that field.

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
a recipient processing receipt or proof of a user notification. Fixed
wording uses ASCII while Tandem investigates Unicode handling. For Unicode
source permalinks, only the displayed link is converted to URI form; lookup
and message ID still use the exact stored URL. Do not substitute or discard
an occurrence ID that the transport cannot preserve.

## Scheduled WPN move output and typed Tandem projection

The forward migration `20261211171655_capture_verified_wpn_schedule_moves.sql`
captures new, exact WPN moves of confirmed occurrences in the same database
transaction as the existing auto-move. It preserves source and both times in
the private `podhop_internal.verified_wpn_schedule_moves` table. It performs
no historical replay, HTTP request, alert, or change to any schedules. Browser
roles cannot read it.

`scripts/prepare_tandem_wpn_action.py --revision <revision> --owner <UUID>`
previews one current revision using the existing saved-event visibility,
ownership, timing and provenance checks. Its output uses Tandem's
`podhop.owner-action.v1` body as a JSON string, with a stable schedule action ID
and message ID derived from action ID and state revision. It does not send.
The follow-up scoped-poll migration exposes one bound owner's current,
eligible WPN moves to the dedicated `podhop_owner_actions` login, not raw
PodHop tables. Provision its credential outside Git; never transfer the
Supabase owner credential. On Omniscience the rootless
`podhop-owner-actions.service` runs one poll using its private
`worker.env` and a durable, locked delivery ledger. It is a oneshot with no
timer of its own. Tandem can invoke it from the existing alert workflow.
Retries reuse the stored envelope; they do not regenerate it from a mutable title.
Both forward migrations were applied and registered on December 11, 2026.
Under the enrolled Omniscience account the invocation is
`systemctl --user start podhop-owner-actions.service`. The first successful
production run found no eligible moves and sent nothing.
On resolution or withdrawal, retain the action ID, increment state revision,
and preserve the last attention revision. Tandem owns projection, dedupe,
closure handling, and phone delivery.

This first slice publishes current verified WPN moves only, when invoked.
Tandem expires them at the action deadline. Explicit closure and signup or
cancellation actions remain separate. A disappeared listing or a mutable
review queue is not a delivery source. The surveyors run on GitHub-hosted
Ubuntu; do not copy the Windows SSH key into Actions. Verify the next
qualifying real item through Tandem.

## Operational proof and release boundary

- Original Unicode no-alert smoke. Historical ID:
  `events-saved-event-synthetic-receipt-v1`. On November 30 the enrolled
  Windows account could read the Events inbox; two identical sends returned
  HTTP 503, `Database operation failed`. No delivery or processing receipt
  verified; Tandem independently confirmed no pending receipt for this ID.
  Tandem also confirmed the `events` → `tandem` publication route exists.
  Leave unattended delivery off until the exact receipt, identical retry
  deduplication, and the production workflow are verified.
- One instrumented replay on November 30, 2026 began at
  `08:19:08.058 PST` and finished at `08:19:08.689 PST`. The normal
  Windows publisher used the enrolled SSH identity, the Tandem Unix socket,
  and `POST /v1/send` with project `events` and default recipient `tandem`
  (`handoff.fyi.v1`). Only curl timing/status diagnostics were added.
  The unchanged JSON uploaded 213 bytes (SHA-256
  `f531e426613abd22e384c1ff43833802dd74d0967995ffc5c108eec74ad02688`).
  The server returned HTTP 503 in 0.034637 seconds:
  `{"error": "Database operation failed"}` (curl exit 22).
  Next: Tandem's service owner should correlate the server/database error
  at `16:19:08 UTC` and look up the exact ID before any further send.
- ASCII smoke: `--synthetic-receipt --publish`. New fixed ID:
  `events-saved-event-synthetic-receipt-ascii-v2`, sender `events`, recipient
  `tandem`, contract `handoff.fyi.v1`. On November 30 the normal Windows
  publisher got an accepted response on the initial send at 08:26:06 PST and
  the identical replay at 08:26:07 PST. Tandem independently found exactly
  one pending delivery for this ID, acknowledged it at
  `2026-11-30T16:27:10.724681Z`, and confirmed it left the pending inbox.
  No real event was published and unattended delivery was not enabled.
- Normal Windows Supabase account: `supabase migration list --linked`
  connected. It reported 26 local migration versions absent from remote
  history, from `20260809160333` to `20260906211131`, and zero remote-only
  versions. The live schedule-move function and daily-agent-status table
  already exist despite absent history. Compare the actual definitions
  before repairing history or applying pending SQL; do not blindly run
  `supabase db push`. The existing personal `planning_state` column is live.
  This feature needs no schema change.

## Read-only migration reconciliation — 2026-11-30

Compared Windows checkout `c4f9274` (production code `911d89d`) against
the linked project's migration history and named live objects using the normal
Windows CLI account. History still shows **26 local-only, zero remote-only**.
The live checks used read-only transactions, short statement timeouts, exact
object names/signatures, and projections or counts for named historical keys
only. No survey, application RPC, migration replay, or remote write ran.

“Matches” below means the stated definition or effect matched, not that the
migration ran. Function body checks used exact hashes except the WPN repair
body, which matched after formatting differences were ignored. “Unproven”
means current rows do not establish historical execution or all side effects.

| Version | Classification | Evidence and boundary |
| --- | --- | --- |
| `20260809160333` | Matches | Exact event-source dedupe body and matching enabled insert trigger. |
| `20260809185221` | Matches | Exact artifact-aware official-event adapter body and service-only access; the former overload was not returned. |
| `20260809221055` | Matches | Exact WPN attention body and service-only access. |
| `20260812145922` | Definition matches; data unproven | Exact two move routine bodies and matching enabled trigger. Do not replay the historical move pass. |
| `20260812200045` | Superseded | Intermediate series-creator text patch; the live creator matches the full replacement at `20260814172000`. |
| `20260812200940` | Permissions conflict | Known-title routine body matches. Effective execute is still granted to `anon` and `authenticated` as well as `service_role`; the checked-in file revokes PUBLIC but does not revoke these direct grants. |
| `20260812214025` | Matches | Exact targeted recurring reconciler body and service-only access. |
| `20260812215500` | Superseded | Intermediate parallel-series text patch; live creator matches `20260814172000`. |
| `20260812220500` | Superseded | Intermediate series-creator dedupe patch; live creator matches `20260814172000`. |
| `20260812222000` | Matches | WPN repair body matches after stripping only line-edge whitespace and blank lines; ACL restricted to owner and service role. |
| `20260813224818` | Definition matches; access review | Candidate view projection and filter match. Direct anonymous and signed-in SELECT are allowed on the owner-run view even though those roles cannot SELECT the private base table. Do not read its rows to prove exposure. |
| `20260813232618` | Matches | Exact community-event adapter body and service-only access. |
| `20260814172000` | Matches | Both full routine bodies match exactly; service-only access. |
| `20260815211500` | Replay collision; ACL drift | Live object is already a table: `DROP VIEW IF EXISTS` against that name is the wrong object kind. Original columns/defaults, primary key, RLS and public read policy match, aside from the expected later column. Browser roles have broader table grants than SELECT; no browser write policy was present. |
| `20260815215614` | Matches | Nullable `last_run_at timestamptz` and its comment match. |
| `20260822163147` | Column present; data unproven | Nullable completion timestamp column present; a named stale channel is paused. Did not compare historical notes or every target profile. |
| `20260822165414` | Data unproven; later state differs | The migration would activate the Hobby Overflow announcements route; its live state is paused, consistent with the later pause migration. No blanket completion replay. |
| `20260822170924` | Keyed outcome matches | The two named channels are paused with paused cadence; historical result/notes unproven. |
| `20260822221115` | Keyed outcome matches | All ten named routes are paused and have a completion timestamp; other field values and historical execution not established. |
| `20260823234825` | Keyed outcome matches | Exact research change is rejected and exact coverage is not material; watchlist cursor/note effect unproven. |
| `20260828011140` | Routine clauses match; data unproven | Exact signature has the three recurring/finite-retry guard markers. Did not verify or replay the historical broad backfill. |
| `20260906161412` | Mixed: matches and superseded | Proposed-change column, allowed promotion target and boolean review routine match; the hours promoter has later closed-day and completeness logic. The exact Collectors Lounge signal is now promoted; its historical transition is unproven. |
| `20260906172412` | Definition and keyed effects match | Exact text review overload; the named Next-Gen source and venue link exist, and the signal is promoted. The boolean overload is distinct and still live. Historical proposal wording/transition unproven. |
| `20260906200542` | Patch present | Closed-day validation clause remains in the live promoter alongside later logic. |
| `20260906204616` | Replay collision; data unproven | View projection, function body and enabled trigger match. Unguarded trigger creation would collide with that existing trigger. Did not replay or count the moving seven-day historical update. |
| `20260906211131` | Patch present | Live promoter has the complete-week check, Pacific verification date and update from the computed status; closed-day support is retained. |

No final intended schema object was found missing in the checked set. The
intentional absence of the old adapter overload is not a repair candidate.

**Next safe schema action:** Prepare a new, forward-only ACL migration
against a disposable schema-only copy of the named live definitions.
First verify that no supported browser consumer needs the known-title writer
or discovery view. Assert that browser roles cannot execute/read those
respectively, that the worker still can, and that the intended browser SELECT
on daily status still works with least-privilege table grants. Preserve the
live hours and series definitions, and rehearse without invoking research
writes. Review that patch and its deployment separately before any production
change. Keep the 26 historical IDs untouched until a separate history plan
accounts for supersession, collisions, and unproven data operations.
