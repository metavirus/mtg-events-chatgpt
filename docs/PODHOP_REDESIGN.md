# PodHop: choose a game in 15 seconds

December 12, 2026 · Implementation handoff. Kavi approved the full redesign.
Continue in order without asking for a new go-ahead per slice. Keep the
existing schedule and deploy verified slices directly to main. Do not treat
this plan as evidence of implementation.

## December 12 checkpoint

- Live: Pages release `52b2e78` and Supabase migrations `20261212184650`
  and `20261212184656`. Public venue reads now select only catalog fields.
  The owner overlay is enrolled explicitly in `podhop_internal.assessment_owner`;
  the operator must enroll the intended owner after restoring a database.
  It also requires a matching active auth session. Do not infer ownership
  from a signed-in role.
- Verified: SQL role readbacks for owner, other authenticated account, missing
  session and guest; live browser guest load and mocked owner/sign-out race in
  the `assessment-privacy` scenario; all four raw exports return 404 on Pages.
  Real owner browser sign-in was not exercised in that scenario. These changes
  do not remove material already available in the public Git repository or its
  history, or clear any previously downloaded copies. Review those separately.
- Next: latest December 12 WPN run `8fcbd697-d4f3-4d61-8916-8689c04b080b`
  contained all four checked source IDs below. A rollback-only dry run of
  the known-title repair matched JJ's `12361439` to
  `jjs-collectibles-ingest-8b0ec1ef1c28e954`. Applied that one observation
  only in a guarded transaction and read back the confirmed Dec 12, 7 PM
  occurrence and its WPN binding. The known-title writer omitted the source
  link; [the exact occurrence link](../supabase/proposals/2026-12-12-attach-jjs-wpn-occurrence-source.sql)
  was attached separately. The unscoped known-title repair was not run.
- Calendar follow-through: migration `20261212185257` stops expired,
  inactive, or not-yet-started weekly slots from obstructing a new event.
  An active overlap still blocked creation in a rollback-only check.
  The [scoped repair](../supabase/proposals/2026-12-12-reconcile-reviewed-wpn-dates.sql)
  saved seven source-linked dates: two Game Cellar 1 PM exceptions, the Endless
  5 PM draft, Next-Gen's regular 7:30 PM Legacy, and three Collectors Lounge
  No Restrictions Commander dates. The obsolete Optimized projection ends
  Dec 11; its historical evidence and preference are unchanged. Calendar
  rendering now suppresses same-series weekly projections on cancelled and
  moved dates as well as confirmed dates. Remaining coverage needs review;
  the seven repairs do not close the backlog.

## Starting point

The signed-out production walkthrough covered Today, filtering, event and
venue drawers, Places search, Events list/week/month, Communities, Briefing,
Updates and Research. Recheck the owner experience separately. The Windows
checkout and production worktree have different commit IDs. Check both roots
and status; preserve unrelated files. Compare with current origin/main.

### 1. Keep personal information private

- app.js loads the catalog and personal authentication concurrently.
  supabaseRows uses the publishable key as bearer even after sign-in.
  Split public facts from a session-bound owner overlay. Resolve owner
  identity with the existing account, not any signed-in user. Restore the
  overlay after login; discard late responses on logout or account change.
  Never put personal prose in the public payload, even if CSS hides it.
- Check evaluations, venue summaries and notes, changes, signals, sources,
  Discord excerpts and the four static JSON files copied by deploy-pages.yml.
  Exclude private exports from Pages. Audit public repo history separately;
  do not rewrite history or change repository visibility without authorization.
- Roll out the public projections and owner reads compatibly before tightening
  base permissions. Verify guest, owner, non-owner, expired session and logout
  with direct API readbacks and browser reloads. Retain facts and directions
  signed out. Check dependent views and grants on community_discovery_candidates
  and reconcile_known_title_missing_occurrences; no browser needs ingest powers.
- Follow docs/TANDEM_SAVED_EVENT_HANDOFF.md for the 26-version ledger gap.
  Recheck signatures after the December 11 changes. Never bulk replay data
  patches, assume absence from version count, or mark unproven effects applied.

### 2. Account for each current listing

The scheduled audit now reports WPN coverage separately from integrity.
Counts describe observations, not games. A slot match is a diagnostic hint,
never a binding. Include all eligible sources independent of personal filters.

- Reproduce December 12 using WPN 12466436 (Endless Middle Earth Chaos Draft,
  5 PM), 12361439 (JJ's Saturday Commander, 7 PM), 12323607 (Game Cellar,
  1 PM vs noon projection) and Collectors Lounge's changed Saturday title.
  Inspect source status, latest successful snapshot membership, branch,
  local date and exact source identity. Do not resurrect older listings
  just because a pending observation still exists. Check December 17 Next-Gen
  11980307 against next-gen-legacy-thursday. Use current ingest_run_id.
- Trace daily_surveyor.py through the promoter; dry-run close_wpn_backlog.py
  before deciding which repairs are safe. Add fixture coverage for two
  distinct games at one venue/time, renamed listing, moved start, stale
  listing, cancellation, recurring exception, duplicate replay and PST/PDT.
  Link exact evidence to the occurrence. Never bulk promote by slot or title.
  Cancelled and moved dates must suppress obsolete projections in app.js
  buildOccurrences. Preserve preferences and the original evidence.
- Make each observation end in confirmed, mapped duplicate, superseded,
  intentionally excluded with reason, or concrete unresolved conflict.
  Expose changes to outstanding exceptions, not repeated unchanged alerts.
  Validate with the normal audit, then open the affected date in the app.
  A successful job is not proof of a complete calendar.

### 3. Finish Discord delivery

- Run 48944872792 verified 26 routes and queued 31 jobs; its calendar receipt
  identified an existing LCC Christmas occurrence, not proof of new creation.
  Trace the four dated classifications (Collectors Lounge x2, ProjectCCG
  Alhambra, JJ's) to source, existing rows, new rows or explicit conflicts.
- The December 12 worker retains title, venue and offset-aware start in
  private coordination for dated candidates, with the original permalink
  restored locally. A rollback-only DB test verified exact-source retention,
  repeat rejection and the queue role's narrow access. Omniscience uses the
  updated worker; the next normal run still needs a real-item readback.
  The normal survey drains dated candidates that an operator has independently
  checked against the original post. Run `python scripts/promote_reviewed_discord_candidates.py --verify-item UUID`
  with JSON stdin containing the original `url` and observed `title`, `venue`,
  `start` (ISO Pacific time with offset). This marks a matching item verified;
  it does not publish. The normal survey requires a matching verified route,
  writes through the existing calendar promoter, and acknowledges only after
  a readback of the occurrence and exact message permalink. Unknown outcomes
  remain retryable. The original-post path can also publish self-contained,
  explicit community announcements without waiting for model interpretation.
  The summary separates newly created and existing occurrences; raw posts and
  source URLs are not copied into public action artifacts.
- Test LCC Christmas, MTG OC's alternative venues and Irvine hours, a
  non-calendar promo, an ambiguous date, changed evidence, retry and duplicate.
  Preserve monitored-channel privacy. Report created, updated, already present,
  reviewed and failed separately. No invented format, proxy, end time or venue.
  Keep interesting one-offs quiet; only verified owner actions use phone push.

### 4. One planning model, multiple views

One selector for the same date, owner and clock. Apply explicit negatives
before ranking and across drawers, search, Places, Communities and Briefing.
Separate hidden-by-owner from lower-ranked suggestions. Show saved events and
good current games first, then favorites, practical remaining store hours and
distance; use saved grade as a tiebreaker. Respect explicit sort. Unknown
distance is a separate group outside radius counts. Never substitute closing
time for event end. Test hide, undo, refresh, day rollover and back navigation.

### 5. Render and review before release

Use independent design PM review on rendered 390×844 and 1366×880 screens
before implementation and again before release. Keep existing dark styling,
logos and recognizable icons. Use representative real-length listings.

- Today: first game currently y≈423 phone / 402 desktop. Target ≤215 / 235,
  three complete phone options above navigation and five desktop choices.
  One search, compact date and filter controls, applied filters visible.
  Align start, event, logo/store, miles, fee, closing time and directions.
  Separate venue, event and directions targets. Expand for source and notes.
- Week: first game currently below the phone viewport. Target ≤285px.
  Remove four summary tiles, select today, switch days in one tap; preserve
  date and scroll on return. Put past dates behind deliberate navigation.
- Places: hours and directions immediately, next game before analysis.
  Replace series inventory and silent 24-item truncation with upcoming games
  and an explicit way to see the rest. Reuse that summary in the quick drawer.
- Inbox: one envelope with distinct, unseen, still-relevant items. Source,
  open and dismiss; sync read state, expire old requests. Route technical
  sweeps to Activity. Preserve useful community discoveries and existing deep
  links. Briefing should not offer a different best bet from Today.
- Research: distinguish reviewed venues from recently checked schedules and
  unresolved coverage. The former 98% indicator measured only the first.

Run scripts/verify_app_ui.mjs with --local-assets --url http://127.0.0.1/
and targeted scenarios, then repeat against deployed Pages. Run text integrity
and relevant tests. Record outcomes here and retire stale backlog wording.
