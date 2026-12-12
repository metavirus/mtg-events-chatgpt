# Discord Surface Frontier

Updated: 2026-08-22

Purpose: this is the compact operating map for Discord survey work. It records
what has already been discovered, which surfaces are ripe for a recurring agent,
which are merely route-captured, and which are blocked. Do not repeat broad
Discord discovery before using this map.

## Current inventory

- Canonical Discord surface data exists in Supabase, split across:
  - `sources`: route/source records, including raw invite or server evidence.
  - `discord_access_profiles`: server-level access and usefulness posture.
  - `discord_channel_watchlist`: exact channel/button targets for recurring
    survey.
- Current normalized map: 12 access profiles and 38 channel watchlist rows.
- Channel status summary from the latest audit:
  - 27 active watchlist rows.
  - 7 paused watchlist rows.
  - 4 blocked/TBD watchlist rows.
  - 21 high-priority watchlist rows.
- A source row by itself is not agent-ready. A Discord route becomes recurring
  survey material only after it has an access profile plus exact mapped channel
  or server-event targets.

## Channel disposition model

Do not create a parallel Discord "hot / ignore" table. The canonical model is
the existing `discord_access_profiles` + `discord_channel_watchlist` map:

- `hot_signal_source`: exact channels/server-event targets that should be
  checked first because they can create urgent or high-value findings. Examples:
  announcements with closure/hour changes, event channels, LFG/meetup channels,
  and any channel with proven `Metavirus` mentions or concrete planning talk.
- `watch`: useful recurring channels that may produce event-adjacent chatter but
  do not need to be treated as urgent every run.
- `sample`: ambiguous or chaotic channels such as `general`, `main`, or
  `lounge`. They get a bounded activity sample before promotion to `hot`/`watch`
  or demotion to quiet handling. Never skip these by name alone.
- `ignore`: channels that should stay out of recurring scan work after a tiny
  confirmation sample, such as memes, bot logs, pure trading, onboarding spam,
  or stale push-only channels with no planning value. Keep the route evidence if
  useful, but do not let it create daily agent work.
- `blocked_repair`: channels with access, role, permission, or read-state
  blockers. These are finite repair items, not recurring scan targets.

Until a dedicated enum exists, encode this disposition through the existing
watchlist fields: priority/cadence, `access_status`, `noise_level`,
`scan_notes`/description, and the cursor fields. The preflight helper already
enforces the important rule: the agent may only inspect exact channels present
in `discord_channel_watchlist`.

## Ripe recurring-agent surfaces

These are the first Discord surfaces to use once the Discord survey agent is
approved. Start here; do not begin with route-only invites.

| Surface | Current posture | First recurring targets | Why it matters |
| --- | --- | --- | --- |
| MTG OC | Joined, accessible, high-value regional community | `#events_activities` daily hot; `#monthly-meetings` daily hot; `#announcements` weekly watch; `#share_feedback_promos` weekly watch; `#welcome` weekly sample/watch | Proven source of meetup coordination. Mentions of `Metavirus`, direct questions, and concrete meetup planning are highest signal. `#questions_comments_suggestions` and `#random` are now intentionally demoted out of daily emphasis as low-yield general lanes. |
| Los Angeles Gayming Society / LAGS | Joined, accessible, high-value LGBTQ+ regional community; included in the cloud runner | `#meet-up` and `#announcements` as hot; `#general` as watch/sample; `#lfg-channel` retained but paused | The August 22 guarded run proved the three active routes after mapping Discord's UI label `LAGaymingSociety` without changing the canonical community name. `#lfg-channel` failed two bounded unique-anchor attempts and is paused rather than poisoning daily health. Community events belong to LAGS; bars, parks, and stores remain host-location context. |
| Legendary Creature Club | Joined/accessible proof exists; daily-style candidate except the separate Events control repair | `#events`, `#lfg`, `#meet-ups`; sample `#mtg` only when needed | Proven source of regional event health, LFG, meetup, and pod-formation chatter. The separate Server Events / Discord Events surface is paused as an exact repair item, not an active daily route. |
| Collectors Lounge | Joined and useful; announcements can carry operational alerts | `#announcements` daily; `#mtg-announcements-and-events` weekly; `#general` weekly; `#event-rules` occasional | Store closures, no-event notices, weekly lineups, Commander rules, and event-adjacent chatter. |
| ProjectCCG community | Preparatory survey complete 2026-08-22; recurring monitoring approved | `#oc-announcements`, `#mtg-announcements`, `#oc-events`, `#mtg-discussion` | All four guarded reads passed. Branch/community announcements and event chatter remain useful, especially for Orange County context. |
| JJ's Collectibles | Preparatory survey complete; November 17 route repair verified locally and in cloud run `44231188539` | `#magic-announcements`, `#magic-general` weekly | The stale `#commander-night` route is paused with its cursor retained. Guarded `#magic-general` read sampled five messages and found event-related discussion and a direct question; no scheduled Events control observed. Both cloud routes passed without writes or Discord state changes. Route proof only, not a new content audit. Preserve Orange/Garden Grove identity boundaries. |
| Kingslayer Games | Preparatory survey complete 2026-08-22; recurring monitoring approved | `#commander`, `#mtg-announcements` weekly | Both guarded routes passed and produced useful event-candidate findings. Do not repeat preparatory surveying without a new material route or access change. |
| Magic & Monsters | Preparatory survey complete; November 18 route check | `#shop-schedule` | Shop schedule passed cloud run `44401794517`. `#mtg-schedule` was not visible after the sidebar loaded; paused without deleting its cursor. Useful mostly for schedule-health and "MTG no longer routine" checks. |
| Krazy Nick's | Preparatory survey complete 2026-08-22; occasional monitoring approved | `#commander` occasional; `#weekly-event-schedule` paused | Commander produced real play/promo coordination. The schedule channel is stale since 2024 and remains known but paused. Do not repeat preparatory surveying without a new material route or access change. |
| Paper Hero's Games | Preparatory survey complete 2026-08-22; recurring route paused | Huntington Beach `#magic-the-gathering` paused | The exact guarded route passed locally but its label was not proven in the headless cloud session. Keep it paused without reopening preparatory surveying. |
| Hobby Overflow | Preparatory survey complete 2026-08-22; routes paused | Magic `#announcements` paused; `#tournament-schedule` paused | Announcements passed locally but not in the headless cloud session. The tournament route is known but Discord acknowledgement prevents render. Both are terminally paused rather than repeatedly retried. |

## Preparatory-survey completion rule

`discord_access_profiles.preparatory_survey_completed_at` is the durable stop
marker. Once populated, the server must not return to preparatory surveying
because time passed or a future agent reacclimated. Completed profiles receive
routine monitoring only. Reopen preparation only for a genuinely new material
route, changed access state, or explicit user request. Channel-level active,
paused, and blocked dispositions remain canonical in
`discord_channel_watchlist`.

## Discord review audit ledger

This table is the machine-checkable completeness record for Discord routes that
have been called reviewed or agent-ready. A channel is not complete unless the
row records scheduled Events, recent chatter, pins/media/images, direct
mentions, and owner-vs-location attribution.

<!-- discord-frontier-audit:start -->
| server | channel | disposition | scheduled_events | recent_messages | pins_media | metavirus_mentions | owner_location_rule |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LAGaymingSociety | #meet-up | hot_signal_source | Discord Event `1537178990249513072`: Magic The GAYthering at Precinct DTLA, Tue Aug 18 2026 6 PM | Checked current/recent meetup thread around the event card and reactions | Event image/card checked; source image evidence attached to LAGS-owned event/signal | Checked; no direct `Metavirus` participation shown in this LAGS event proof | LAGS/community-owned event; Precinct DTLA is host location text/context, not promoted as store owner |
| LAGaymingSociety | #announcements | hot_signal_source | Discord Event observed: Gaymer Night at WERK Long Beach, Thu Aug 20 2026 8 PM | Checked recent announcement activity | Announcement/event card media checked | Checked; no direct `Metavirus` mention observed | LAGS/community-owned event; WERK Long Beach is host location context unless separately promoted |
| LAGaymingSociety | #general | watch | No current scheduled Discord Event promoted from this channel | Checked bounded current chatter sample; found MTG-adjacent Witch's Cottage Tuesday discussion | No event-card media promoted from this sample | Checked; no direct `Metavirus` mention observed | Chatter-only route; do not promote host bars/places without a concrete event source |
| MTG OC | #events_activities | hot_signal_source | Server Events surface checked; no upcoming Discord Events shown on Aug 14 2026 | Checked Aug 1-9 current meetup/prerelease chatter: six-person planning, Collectors Lounge prerelease question, and post-event follow-up | Pinned post checked: channel is for events, activities, Meetup page items, LGS visits, food, and casual plans; image/media affordance present but no event image promoted | Checked; direct `Metavirus` participation observed Aug 2, Aug 8, and Aug 9 | MTG OC/community-owned planning route; store names such as Collectors Lounge are host/location context unless separately promoted |
| MTG OC | #monthly-meetings | watch | Server Events surface checked; no upcoming Discord Events shown on Aug 14 2026 | Checked May-July planning/LFG sample: Magic & Monsters, Shuffle & Cut, Collectors Lounge, Comic Quest, Paper Hero's, Joyful Toad, Commander brackets, and team-prerelease planning | Pinned post checked; channel carries recurring meetup coordination and standing community orientation, with no event-card media promoted from this sample | Checked; direct `Metavirus` participation observed in July team-prerelease planning | MTG OC/community-owned coordination route; mentioned stores are locations/source texture, not event owners without independent store source |
| MTG OC | #announcements | watch | Server Events surface checked; no upcoming Discord Events shown on Aug 14 2026; older Meetup link observed for TMNT Prerelease at Collector's Lounge on Feb 27 2026 | Checked announcement sample: Feb 2026 event announcements and June 2026 Facebook group launch; no current Aug hot item visible | Pinned Facebook-group announcement checked; Meetup card/link media observed for older prerelease announcement | Checked; no direct `Metavirus` mention observed in sampled announcements | MTG OC owns community announcements; Collector's Lounge and other stores are host/location context unless a separate store-controlled source owns the event |
| Legendary Creature Club | #events | hot_signal_source | Guild Events surface attempted separately on Aug 14 2026 and failed closed because no unique Events control was observed | Checked five visible messages from Aug 13 2026; no current event-health, cancellation, attendance, or community-activity finding | No event-card media promoted from this bounded sample | Checked; no direct `Metavirus` mention observed in sampled messages | LCC/community route; quiet current window does not lower durable route value |
| Legendary Creature Club | #lfg | hot_signal_source | No scheduled Discord Event promoted from this channel | Checked bounded current window on Aug 14 2026; zero extractable visible messages | No event-card media promoted from this bounded sample | Checked; no direct `Metavirus` mention observed | LCC/community LFG route; quiet current window does not lower durable route value |
| Legendary Creature Club | #meet-ups | hot_signal_source | No scheduled Discord Event promoted from this channel | Checked five visible messages from Jul 24-Aug 5 2026; found real same-night meetup/location coordination from Jul 24, stale by Aug 14 | No event-card media promoted from this bounded sample | Checked; no direct `Metavirus` mention observed | LCC/community meetup route; stale host/location chatter proves channel value but creates no current Signal/Event |
| Legendary Creature Club | Discord Events | hot_signal_source | Events-mode check failed closed on Aug 14 2026: Discord Events control was not uniquely reachable / not observed | No event detail read; safe guild navigation succeeded before the blocked Events-surface step | No event-card media promoted | Checked; no direct `Metavirus` mention observed | Exact repair item before automation depends on this surface; do not infer no events from failed Events-control visibility |
<!-- discord-frontier-audit:end -->

## Blocked or finite-repair surfaces

These should not be put into the daily agent until the exact blocker is
resolved. A blocked route is not a reason to reopen full store research.

| Surface | Current issue | Next bounded step |
| --- | --- | --- |
| Legendary Creature Club Server Events / Discord Events | Guarded proof failed closed on Aug 14 2026 because no unique Events control was reachable. | Keep the row out of routine daily automation until one exact Events-surface repair proof succeeds. |
| Hobby Overflow `#tournament-schedule` | Exact route is known, but Discord acknowledgement prevents content render. | Keep paused. Reopen only after a material access change; do not repeat the preparatory survey. |

## 2026-08-16 classification tighten-up

- Repaired live source-to-entity linkage for the Los Angeles Gayming Society
  Discord profile plus channel source rows, so future surface checks aggregate
  cleanly onto the canonical LAGS community instead of depending on fallback
  matching.
- Demoted MTG OC `#welcome` from daily-hot posture to weekly sample/watch.
- Demoted MTG OC `#questions_comments_suggestions` and `#random` to low-priority
  occasional sample lanes. They remain valid route evidence, but they are not
  worth daily recurring-agent attention.
- Kept MTG OC `#share_feedback_promos` as a useful non-core weekly watch lane
  rather than a primary daily planning surface.
- Paused the separate Legendary Creature Club Server Events / Discord Events row
  as `blocked_tbd` until the exact Events-control repair is proven. The text
  channels remain approved recurring routes.

## Route-captured but not agent-ready

LAGS `#lfg-channel` is not an active repair obligation. Its known route is
preserved in paused state after the bounded August 22 proof; reopen it only if
new channel activity or a changed Discord anchor justifies another attempt.

The remaining ten known route leads were terminally classified on August 22.
Each now has a completed `discord_access_profiles` row and must not return to
preparatory surveying without materially new evidence or an explicit user
request.

- Buddies, Next-Gen, Tilted, and Turn Zero: official invites preserved, but
  Discord texture is optional and does not justify joining while stronger
  public sources answer current planning needs.
- CoreTCG, GXGAMERS, and Otaku Vault: terminally paused as low-priority or poor
  personal-fit routes.
- Collector Legion, Spellhold, and The Guild House: their existing bounded
  Discord baselines are accepted as completed preparatory surveys. No recurring
  routes were added because current official/calendar/social sources are
  stronger and avoid duplicate monitoring.

There are no unresolved known Discord route candidates. A genuinely new route
is new evidence, not permission to reopen completed profiles wholesale.

## Community/source modeling rules

- Groups stay separate from stores and host venues. A meetup can happen at a
  store, bar, house, park, or spaceship without becoming official programming
  of that location.
- Community-organized events should be owned by the community/group and carry
  the host location as location text or linked host context.
- All sources are first-class evidence. Discord, Instagram, Facebook, WPN, a
  website, or a flyer can be authoritative for the fact it actually supports.
  Do not measure Discord against WPN as if WPN were the gold standard.
- General or main channels may be valuable when active. Do not classify a
  channel as useless by name alone. Inspect activity and purpose.

## Signal classes worth surfacing

High-signal Discord findings:

- Direct mentions or questions involving `Metavirus`.
- Concrete meetup coordination: who is going, where, day/time, capacity, format,
  ride/parking/logistics, or "anyone want to play tonight?"
- Operational notices: closure, changed hours, no events, cancellation,
  postponement, moved location, sold out, or special schedule.
- Event announcements or meaningful event-adjacent chatter, including tentative
  plans when the uncertainty is useful.
- Community pulse that changes practical planning: attendance is poor, a league
  is on hiatus, a channel/server is active again, or a route is stale.

Quiet outcomes:

- Memes, generic card trading, commerce-only chatter, bot noise, and social
  chatter with no Magic/community planning value.
- No-delta checks, blocked content, stale push-only channels, and route-only
  findings should land as quiet surface coverage, not public Signals.

## Next implementation checkpoint

### December 5: Discord-to-calendar proof

The existing daily worker now reads a visible, uniquely verified community
Server Events panel once per guild. It extracts a bounded dialog, keeps
Discord acknowledgements blocked, and passes structured dated cards, explicit
weekly plans, and dated venue confirmations from both mapped and discovered
channels to the calendar writer. A discovery is no longer counts-only.

The writer uses the existing community-event promoter for dated cards. It
links matching recurrences without duplicating them, keeps variable venues
unassigned on the series, and confirms a named venue only for the matching
date. Ambiguous matches go to the existing Codex coordination queue. A failed
item does not stop other items, but its route cursor is not advanced; the
sanitized aggregate distinguishes calendar failures from successful coverage.
No new schedule or credentials are required.

An organizer-posted Magic event card with a date, time, and identified
location is calendar evidence even if no format is named. Preserve the
unknown format rather than inferring Commander from the community.

The scheduled reader stages new, short excerpts from already-mapped monitored
channels in the private interpretation queue after body-only extraction and
redaction. No DMs, discovered/unmapped channels, links, user mentions, or
Discord IDs are passed to the model. The original permalink stays in PodHop.
Omniscience's `podhop-discord-interpretation.service` uses the PodHop-owned,
plan-sharing grant and the dedicated queue-only database login. Its existing
owner-action hook starts it asynchronously, without adding a schedule or
making alert polling depend on inference.

Clear events, noteworthy non-calendar items, and ambiguous leads from
interpretation are source-linked private research candidates, never automatic
calendar changes or Tandem notices. Dated candidates retain literal title and
venue and an offset-aware start alongside the original permalink. The date
still needs source verification; the model cannot publish. Routine items are recorded as processed
without a review card. Queue failures preserve mapped cursors; provider
failures leave the source queued with a sanitized retry reason. Accepted
source revisions do not reappear on replay. The verified structured-calendar
path remains independent.

The separate `scripts/discord_chatgpt_smoke.mjs` remains synthetic-only. Do not
paste credentials into commands or logs, reuse another app's credentials, or
configure paid fallback. Verify purchased-credit use is off before enabling
the private worker. The
[Sign in with ChatGPT inference guide](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
defines the transport.

Regression cases: LCC's December 7 Commander meetup at Joe Jost's, MTG OC's
December 3 weekly schedule, and its December 4 two-night venue confirmation.
Use `node --test scripts/test_discord_calendar.mjs` for the routing fixture and
`scripts/test_discord_calendar_writer.py` with a disposable localhost
`podhop_discord_fixture` database for SQL and replay checks. Existing capture
limits, archived forum coverage, and schedule delay are separate work.

### Forum and history catch-up

Mapped forum channels read rendered post cards by their numeric thread IDs.
The guard checks the exact guild, parent, and thread route; extraction reads
only that thread's messages. Calendaring retains the originating thread
permalink. Per-post cursors live in the parent watch row and only verified
posts update their cursors. Inaccessible or unrendered posts are not proof of
quiet.

For a mapped route with a previous message ID, automatic catch-up uses the
existing per-route timeout rather than stopping after a fixed window count.
An explicit diagnostic window override is still honored. Adjacent
windows must overlap and the exact saved ID must be observed before advancing.
If the bounded run cannot reach it, the old cursor and sanitized reason are
retained and the run reports a warning. This does not claim to cover archived
forum posts or history beyond Discord's bounded UI window.

Release proof is a scheduled run's sanitized calendar summary plus a targeted
Supabase read of any newly created Discord-linked occurrence. A replay of an
existing manual calendar entry is not proof of unattended creation. The cron
is unchanged.

The next Discord automation step is not "discover Discord again." It is the
daily-sweep ladder below. Do not skip ahead to broad automation.

### Daily Discord automation ladder

Phase 0 is complete for the recurring allowlist: bounded manual/guarded proofs
over exact mapped watchlist rows cover MTG OC, Legendary Creature Club channel
rows, Collectors Lounge, and the three proven LAGS routes. LCC's guild Events
surface and LAGS `#lfg-channel` remain excluded.

Phase 1 first-batch proof is complete as of August 15, 2026. Collectors Lounge
was surveyed through guarded UI-native reads of `#announcements`,
`#mtg-announcements-and-events`, `#general`, and `#event-rules`; the watchlist
rows and aggregate surface coverage are updated in Supabase. Outcomes were
quiet coverage for `#announcements`, current useful event-adjacent findings in
`#mtg-announcements-and-events` and `#general`, and stale useful policy context
in `#event-rules`.

Phase 2 is complete enough for local proof: the local micro-sweep script
`scripts/run_discord_daily_survey.mjs` exists. It reads active
`discord_channel_watchlist` rows, applies the v1 allowlist, preflights
`safe_access_mode`, runs the existing guarded UI-native reader, classifies the
bounded window, can update watchlist state, and emits a JSON log. V1 includes
only MTG OC, LCC channel rows that are not `needs_deeper_replay`, and
Collectors Lounge. It supports `--dry-run`, `--plan-only`, `--limit`,
`--surface`, `--write-watchlist`, `--no-signal-writes`, and `--json-log`.
Plan-only, one-row guarded dry-run proof, Collectors scoped dry-run
classification, one-row write-watchlist proof, and overlapping-run lock check
passed on August 15.

Phase 3 full local proof is complete. One-row write-watchlist proof passed on
Collectors `#announcements` with Signal/Event writes disabled. A 12-row MTG OC
+ Collectors write-watchlist proof excluding LCC passed on August 15 in about
3m37s with 0 failed rows. Then eligible LCC channel routes were repaired by
using the documented `Stores/Local` folder hint, and the full v1 allowlist
passed on August 15 in about 4m53s: 16 selected, 16 guarded reads, 16 watchlist
writes, 0 failed rows, 5 quiet coverage, 6 event candidates, 4 stale useful
contexts, and 1 accepted-signal-class finding. Signal/Event writes remained
disabled. The old LCC guild Events row remains excluded as `needs_deeper_replay`.

Phase 4 is GitHub Actions. Only after Phase 3 passes, add
`.github/workflows/daily-discord-survey.yml` with a strict timeout, daily
morning PT schedule, manual dispatch, JSON-log artifact upload, and no commits
of generated logs.

Phase 5 measured expansion began on August 22 with LAGS. A full local pass
proved the prior three-profile set, then a scoped LAGS rerun proved
`#announcements`, `#meet-up`, and `#general` after adding the exact Discord UI
label alias. The final recurring plan contains 16 proven active routes. Add
JJ's, Kingslayer, and Krazy Nick's then completed their one-time preparatory
surveys: five useful routes entered the recurring set and one stale schedule
route was paused. The terminal completion pass then proved eight routes across
Hobby Overflow, Paper Hero's, Magic & Monsters, and ProjectCCG. Hobby Overflow
`#tournament-schedule` was explicitly paused behind Discord acknowledgement.
All 12 mapped profiles are now complete. The cloud pressure test terminally
paused Hobby Overflow announcements and Paper Hero's after local-only proofs,
leaving a final recurring plan of 27 proven routes. Add other store/community
channels only after one bounded
proof; do not convert route visibility alone into recurring monitoring.

### V1 outcome contract

Every automated surface run emits exactly one outcome:

- `accepted_signal`
- `event_candidate`
- `quiet_coverage`
- `blocked_repair`
- `stale_useful_context`

Only current, actionable findings create app-visible Signals or event proposals:
direct `Metavirus` mentions/questions, current/tomorrow meetup coordination,
closures/no-event/cancellation/moved-location notices, concrete dated event
facts, or material access/source-health problems. Quiet, noisy, stale, or
blocked runs update monitoring state only.

Post-event references are not event candidates merely because they contain
words such as `Commander`, `Friday`, or `event`. Lost-item chatter, retrospective
social remarks, and expired relative dates such as an old `tomorrow` update are
quiet coverage. An event candidate requires a still-actionable relative date or
current concrete scheduling fact; current cancellations and same-day LFG remain
material.
