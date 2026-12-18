# PodHop operations

## Check what landed

Use the normal account. Compare the scheduled run, database receipt and
visible date. Keep evidence private. Do not dispatch jobs to check status.

- Wizards: run `python scripts/calendar_readiness.py` to compare the latest cache content hash with the live ingest
  fingerprint and reconciliation status. Staged means the observations
  landed, not that games were added. Reconciled runs may be quiet or
  published. Inspect the promotion error before
  retrying. Use the current snapshot, never replay an obsolete schedule
  over newer evidence. Verify source bindings and run
  `python scripts/audit_event_integrity.py --fail-on-critical`.
  Missing slot counts are coverage leads, not confirmed missing games.
- Discord: inspect the scheduled summary's route gaps, queue failures,
  calendar and reviewedCalendar receipts. Only created=true with an exact
  occurrence, event_sources permalink and matching app date proves a new
  listing. For reviewed posts see [verification](PODHOP_REDESIGN.md#3-finish-discord-delivery).
  Never infer a date from a model summary. Optional proxy or pod details
  must not block publication.
  To check a dated receipt in the deployed app, run
  `node scripts/verify_app_ui.mjs --scenario calendar-receipt --occurrence ID --at ISO_INSTANT --title TITLE --venue VENUE --time TIME`
  with a Pacific instant before the start on the event day and the displayed
  time (for example, "5 PM"). The scenario fixes the browser clock, not data.
- Supabase is canonical. Use the [write workflow](SUPABASE_OPERATIONAL_WRITE_WORKFLOW.md).
  Apply only reviewed forward changes; the [ledger reconciliation](TANDEM_SAVED_EVENT_HANDOFF.md)
  identifies historical collisions. Do not bulk push or baseline those IDs.

## Shared operations

PodHop owns routine work and recovery. Use the existing job, app account
and saved receipts first. Do not add a service, credential, schedule or
approval to address a failure the existing path can handle. For a genuine
shared blocker send one sourced request through the enrolled channel.
Preserve uncertain outcomes until checked. Keep ordinary successful polls quiet.

For guidance changes, apply the current revision before recording adoption.
Follow the [sharing rules](https://github.com/metavirus/tandem/blob/main/docs/app-communications.md#discover-and-offer-useful-signals)
for stable IDs, corrections and downstream readback. No new feeds are enabled.
For existing AI work reuse the app grant; no new paid fallback. For UI work
use independent design review of desktop and phone renders before coding
and before release. Check the first useful action, then remove redundant copy.

At pickup or resume, check the private [events inbox](https://github.com/metavirus/tandem/blob/main/docs/app-communications.md#inbox-first).
Use the enrolled events header, not a different app identity. Apply relevant
guidance locally, record the result, then acknowledge the original sender
and ID. Do not execute old trials as fresh instructions. A health reply
is not a saved disposition. Retry unchanged messages with the same ID.

### Scheduled survey failures

Check `~/.local/state/podhop-owner-actions-ledger/survey-inbox.json` on
Omniscience. The existing PodHop unit runs `scripts/survey_inbox.py` on
exit, polling public scheduled-run metadata about every five minutes.
Deploy the script alongside the drain when updating the unit. For Wizards,
the watcher checks a run-specific publication receipt before treating a
cancelled or failed run as unresolved, and revisits an open incident when
its receipt arrives. It never replays an unconfirmed write. Other failures
still require investigation; Tandem's shared receiver routes typed requests,
but ordinary FYIs remain app-owned.

`checked` is the last successful lookup (Unix seconds). `open` lists
unresolved incidents. Each first failure writes a local message before
sending Tandem a quiet FYI. Missing `sent` means retry pending; preserve
the ledger and message ID. A subsequent passing run closes the incident,
not proof of a new calendar date. Check the Discord summary for gaps
before replaying anything. Partial scheduled coverage fails after upload.

On Omniscience check user journals for podhop-discord-interpretation.service
and podhop-owner-actions.service. Successful oneshots can be inactive.
Preserve PODHOP_SIWC_SDK_PATH=/opt/tandem/chatgpt/dist/index.js on redeploy.
Use the [operator guide](https://github.com/metavirus/tandem/blob/main/docs/deploy-to-omniscience.md)
and [server principles](https://github.com/metavirus/tandem/blob/main/docs/server-design-principles.md).
Tandem's existing alert service requests the scoped saved-move poll.
No new timer. Separate a zero-result poll, transport receipt and actual
delivery. See [publisher boundaries](TANDEM_SAVED_EVENT_HANDOFF.md).

PodHop owns the organizer's wording, date, source and local exceptions.
Use [dated Commander guidance](https://github.com/metavirus/tandem/blob/main/docs/reference/commander-policy.md)
for definitions. Preserve ranges and unknowns. Do not infer deck suitability.
