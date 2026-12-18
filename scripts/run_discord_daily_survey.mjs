import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { classifyDiscordFindings, conciseDiscordFinding } from './lib/discord_finding_classifier.mjs';
import { countDiscordDiagnosticMatches } from './lib/discord_route_discovery.mjs';
import { collectDiscordCalendar, deliverDiscordCalendar, parseDiscordEventDialog } from './lib/discord_calendar.mjs';
import { collectInterpretationJobs } from './lib/discord_interpretation.mjs';

const ROOT = process.cwd();
const LOG_DIR = path.join(ROOT, 'work', 'discord-daily-survey', 'logs');
const LATEST_SUMMARY_PATH = path.join(ROOT, 'work', 'discord-daily-survey', 'latest-run-summary.json');
const LOCK_PATH = path.join(ROOT, 'work', 'discord-readonly', 'discord-daily-survey.lock');
const UI_NATIVE_MODE = 'ui_native_navigation_verified';
const EXACT_CHANNEL_URL = /^https:\/\/discord(?:app)?\.com\/channels\/(\d+)\/(\d+)$/i;
const V1_PROFILE_SOURCE_IDS = new Set([
  'src-discord-mtg-oc-community',
  'src-lcc-discord-2026-07-28',
  'src-collectors-discord-2026-07-14',
  'src-discord-los-angeles-gayming-society',
  'src-jjs-discord-magic-announcements-2026-07-18',
  'src-kingslayer-discord-route-2026-07-18',
  'src-kng-discord-2026-07-14',
  'src-hobbyoverflow-discord-invite-2026-07-15',
  'src-magicandmonsters-discord-route-2026-07-18',
  'src-paper-heros-discord-magic-hb-2026-07-20',
  'src-projectccg-discord-route-2026-07-18'
]);
const STORES_LOCAL_PROFILE_SOURCE_IDS = new Set([
  'src-collectors-discord-2026-07-14',
  'src-discord-mtg-oc-community',
  'src-lcc-discord-2026-07-28',
  'src-jjs-discord-magic-announcements-2026-07-18',
  'src-kingslayer-discord-route-2026-07-18',
  'src-kng-discord-2026-07-14',
  'src-hobbyoverflow-discord-invite-2026-07-15',
  'src-magicandmonsters-discord-route-2026-07-18',
  'src-paper-heros-discord-magic-hb-2026-07-20',
  'src-projectccg-discord-route-2026-07-18'
]);
const UI_SERVER_LABELS = new Map([
  ['src-discord-los-angeles-gayming-society', 'LAGaymingSociety'],
  ['src-hobbyoverflow-discord-invite-2026-07-15', 'Hobby Overflow Store'],
  ['src-paper-heros-discord-magic-hb-2026-07-20', "Paper Hero's Games"]
]);
const RESULT_TO_WATCHLIST = {
  accepted_signal: 'useful',
  event_candidate: 'useful',
  quiet_coverage: 'quiet',
  blocked_repair: 'needs_deeper_replay',
  stale_useful_context: 'stale'
};
const OUTCOME_TO_SURFACE_CHECK = {
  accepted_signal: {
    disposition: 'inspected_current',
    isUseful: true,
    materiality: 'high',
    materialChange: true
  },
  event_candidate: {
    disposition: 'inspected_current',
    isUseful: true,
    materiality: 'high',
    materialChange: true
  },
  stale_useful_context: {
    disposition: 'stale',
    isUseful: true,
    materiality: 'high',
    materialChange: true
  },
  quiet_coverage: {
    disposition: 'not_material',
    isUseful: false,
    materiality: 'low',
    materialChange: false
  },
  blocked_repair: {
    disposition: 'unsafe_tbd',
    isUseful: false,
    materiality: 'low',
    materialChange: false
  }
};
const SURFACE_OUTCOME_PRIORITY = {
  accepted_signal: 5,
  event_candidate: 4,
  stale_useful_context: 3,
  quiet_coverage: 2,
  blocked_repair: 1
};
const PYTHON = process.platform === 'win32' ? 'python.exe' : 'python';
const QUERY_TIMEOUT_MS = 45_000;
const PREFLIGHT_TIMEOUT_MS = 30_000;
const HARNESS_TIMEOUT_MS = 120_000;
const WRITE_TIMEOUT_MS = 45_000;

function parseArgs(argv) {
  const args = {
    dryRun: false,
    planOnly: false,
    writeWatchlist: false,
    noSignalWrites: false,
    jsonLog: false,
    limit: null,
    surface: null,
    excludeSurfaces: [],
    maxVisibleMessages: 5,
    maxReadWindows: 3,
    explicitReadWindows: false,
    maxRouteRetries: 1
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--plan-only') args.planOnly = true;
    else if (arg === '--write-watchlist') args.writeWatchlist = true;
    else if (arg === '--no-signal-writes') args.noSignalWrites = true;
    else if (arg === '--json-log') args.jsonLog = true;
    else if (arg === '--limit') args.limit = Number.parseInt(argv[++i] || '', 10);
    else if (arg === '--surface') args.surface = argv[++i] || null;
    else if (arg === '--exclude-surface') args.excludeSurfaces.push(argv[++i] || '');
    else if (arg === '--max-visible-messages') args.maxVisibleMessages = Number.parseInt(argv[++i] || '', 10);
    else if (arg === '--max-read-windows') {
      args.maxReadWindows = Number.parseInt(argv[++i] || '', 10);
      args.explicitReadWindows = true;
    }
    else if (arg === '--max-route-retries') args.maxRouteRetries = Number.parseInt(argv[++i] || '', 10);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (args.limit !== null && (!Number.isInteger(args.limit) || args.limit < 0)) {
    throw new Error('--limit must be a non-negative integer');
  }
  if (!Number.isInteger(args.maxVisibleMessages) || args.maxVisibleMessages < 1 || args.maxVisibleMessages > 5) {
    throw new Error('--max-visible-messages must be 1 through 5');
  }
  if (!Number.isInteger(args.maxReadWindows) || args.maxReadWindows < 1 || args.maxReadWindows > 10) {
    throw new Error('--max-read-windows must be 1 through 10');
  }
  if (!Number.isInteger(args.maxRouteRetries) || args.maxRouteRetries < 0 || args.maxRouteRetries > 2) {
    throw new Error('--max-route-retries must be 0 through 2');
  }
  if (args.writeWatchlist && !args.dryRun) args.noSignalWrites = true;
  return args;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
    timeout: options.timeout ?? undefined,
    ...options
  });
  return result;
}

function assertOk(result, label) {
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(`${label} timed out`);
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${label} failed${output ? `:\n${output}` : ''}`);
  }
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replaceAll("'", "''")}'`;
}

function pgTextArrayToList(value) {
  if (Array.isArray(value)) return value;
  if (!value || value === '{}') return [];
  return String(value).replace(/^\{|\}$/g, '').split(',').map((part) => part.trim()).filter(Boolean);
}

function fetchWatchlistRows() {
  const sql = `
select
  w.id,
  w.profile_source_id,
  p.server_name,
  w.channel_source_id,
  w.channel_name,
  w.channel_url,
  w.channel_type,
  w.priority,
  w.cadence,
  w.monitoring_status,
  w.safe_access_mode,
  w.expected_signal_types,
  w.latest_run_result,
  w.last_checked_at,
  w.last_seen_message_id,
  w.last_seen_message_at,
  w.notes,
  coalesce(channel_link.entity_type, profile_link.entity_type, fallback_community.entity_type) as entity_type,
  coalesce(channel_link.entity_id, profile_link.entity_id, fallback_community.entity_id) as entity_id
from public.discord_channel_watchlist w
join public.discord_access_profiles p on p.source_id = w.profile_source_id
left join lateral (
  select es.entity_type, es.entity_id
  from public.entity_sources es
  where es.source_id = w.channel_source_id
  order by es.entity_type, es.entity_id
  limit 1
) channel_link on true
left join lateral (
  select es.entity_type, es.entity_id
  from public.entity_sources es
  where es.source_id = w.profile_source_id
  order by es.entity_type, es.entity_id
  limit 1
) profile_link on true
left join lateral (
  select 'community'::text as entity_type, c.id as entity_id
  from public.communities c
  where lower(c.name) = lower(p.server_name)
    and c.primary_channel = 'Discord'
  order by c.id
  limit 1
) fallback_community on true
order by
  case w.priority when 'high' then 1 when 'medium' then 2 else 3 end,
  case w.cadence when 'daily' then 1 when 'weekly' then 2 when 'occasional' then 3 else 4 end,
  p.server_name,
  w.channel_name;`;
  const result = run(PYTHON, ['scripts/supabase_query.py', '--sql', sql], { timeout: QUERY_TIMEOUT_MS });
  assertOk(result, 'watchlist query');
  return JSON.parse(result.stdout).rows.map((row) => ({
    ...row,
    expected_signal_types: pgTextArrayToList(row.expected_signal_types)
  }));
}

function isV1Eligible(row) {
  return (
    V1_PROFILE_SOURCE_IDS.has(row.profile_source_id) &&
    row.monitoring_status === 'active' &&
    row.safe_access_mode === UI_NATIVE_MODE &&
    row.latest_run_result !== 'needs_deeper_replay' &&
    EXACT_CHANNEL_URL.test(row.channel_url || '')
  );
}

function applySurfaceFilter(rows, surface) {
  if (!surface) return rows;
  const needle = surface.toLowerCase();
  return rows.filter((row) => (
    row.id.toLowerCase().includes(needle) ||
    row.server_name.toLowerCase().includes(needle) ||
    row.channel_name.toLowerCase().includes(needle) ||
    row.profile_source_id.toLowerCase().includes(needle)
  ));
}

function matchesSurface(row, surface) {
  const needle = surface.toLowerCase();
  return (
    row.id.toLowerCase().includes(needle) ||
    row.server_name.toLowerCase().includes(needle) ||
    row.channel_name.toLowerCase().includes(needle) ||
    row.profile_source_id.toLowerCase().includes(needle)
  );
}

function applySurfaceExclusions(rows, surfaces) {
  const needles = surfaces.map((surface) => surface.toLowerCase().trim()).filter(Boolean);
  if (needles.length === 0) return rows;
  return rows.filter((row) => !needles.some((needle) => matchesSurface(row, needle)));
}

function folderNameFor(row) {
  if (STORES_LOCAL_PROFILE_SOURCE_IDS.has(row.profile_source_id)) return 'Stores/Local';
  return '';
}

function uiServerLabelFor(row) {
  return UI_SERVER_LABELS.get(row.profile_source_id) || row.server_name;
}

function preflight(rows) {
  if (rows.length === 0) return { skipped: true, stdout: 'No rows selected.' };
  const args = ['scripts/discord_route_preflight.py', '--method', 'ui_native'];
  for (const row of rows) args.push('--channel-url', row.channel_url);
  const result = run(PYTHON, args, { timeout: PREFLIGHT_TIMEOUT_MS });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr
  };
}

function parseHarnessJson(stdout) {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Discord harness did not print JSON');
  return JSON.parse(stdout.slice(start, end + 1));
}

function runHarnessAttempt(row, args) {
  const env = { ...process.env };
  if (args.dryRun) env.DISCORD_READONLY_NO_SESSION_SAVE = '1';
  if (!env.CODEX_NODE_MODULES) {
    env.CODEX_NODE_MODULES = 'C:\\Users\\kavig\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\node\\node_modules';
  }
  const result = run('node', [
    'scripts/discord_readonly_ui_native_test.mjs',
    row.channel_url,
    args.eventsMode ? 'events' : 'content',
    uiServerLabelFor(row),
    folderNameFor(row),
    row.channel_name,
    String(args.maxVisibleMessages),
    'routine_survey',
    String((row.last_seen_message_id || Object.keys(forumCursors(row.notes)).length) && !args.explicitReadWindows ? 10 : args.maxReadWindows),
    JSON.stringify(args.discovery || null),
    row.last_seen_message_id || '',
    JSON.stringify(forumCursors(row.notes)),
    String(!args.explicitReadWindows ? HARNESS_TIMEOUT_MS : 0)
  ], {
    env,
    timeout: HARNESS_TIMEOUT_MS
  });
  if (result.error?.code === 'ETIMEDOUT') {
    return {
      rowId: row.id,
      channelName: row.channel_name,
      serverName: row.server_name,
      status: 'harness_timed_out',
      outcome: 'blocked_repair',
      watchlistResult: RESULT_TO_WATCHLIST.blocked_repair,
      routeState: 'blocked_for_this_run',
      failureStage: 'harness_timeout',
      failureReason: `ui-native Discord read timed out after ${Math.round(HARNESS_TIMEOUT_MS / 1000)} seconds`,
      externalDiscordStateChanged: null,
      prohibitedSuccessfulResponses: [],
      logPath: null,
      error: null
    };
  }
  if (result.status !== 0) {
    let harness = null;
    try {
      harness = parseHarnessJson(result.stdout);
    } catch {
      harness = null;
    }
    return {
      rowId: row.id,
      channelName: row.channel_name,
      serverName: row.server_name,
      status: harness?.status || 'harness_failed',
      outcome: 'blocked_repair',
      watchlistResult: RESULT_TO_WATCHLIST.blocked_repair,
      routeState: harness?.routeState || 'blocked_for_this_run',
      failureStage: harness?.failureStage || null,
      failureReason: harness?.failureReason || null,
      externalDiscordStateChanged: harness?.externalDiscordStateChanged ?? null,
      prohibitedSuccessfulResponses: harness?.prohibitedSuccessfulResponses || [],
      logPath: harness?.logPath || null,
      error: harness
        ? null
        : [result.stdout, result.stderr].filter(Boolean).join('\n').slice(0, 4000)
    };
  }
  const harness = parseHarnessJson(result.stdout);
  if (args.eventsMode) {
    return {
      rowId: row.id, channelUrl: row.channel_url, entityType: row.entity_type, entityId: row.entity_id,
      profileSourceId: row.profile_source_id, serverName: row.server_name,
      routeState: harness.routeState, externalDiscordStateChanged: harness.externalDiscordStateChanged,
      prohibitedSuccessfulResponses: harness.prohibitedSuccessfulResponses,
      calendarDialog: harness.discordEventsWindow?.rootRole === 'dialog' ? harness.discordEventsWindow.text : null
    };
  }
  return classifyHarness(row, harness);
}

function isRetryableRouteFailure(result) {
  const transientShell = result.failureStage === 'discord_home_loaded' &&
    result.failureReason === 'authenticated Discord account shell was not proven';
  return result.outcome === 'blocked_repair' &&
    result.status === 'failed_closed' &&
    (transientShell || (['guild_selected', 'guild_channel_sidebar_checked'].includes(result.failureStage) &&
    ['mapped channel anchor is not uniquely visible after guild selection',
      'mapped channel click intercepted by Discord overlay'].includes(result.failureReason))) &&
    result.externalDiscordStateChanged === false &&
    result.prohibitedSuccessfulResponses.length === 0;
}

function runHarness(row, args) {
  const attempts = [];
  for (let attempt = 0; attempt <= args.maxRouteRetries; attempt += 1) {
    const result = runHarnessAttempt(row, args);
    attempts.push({
      attempt: attempt + 1,
      status: result.status,
      outcome: result.outcome,
      failureStage: result.failureStage || null,
      failureReason: result.failureReason || null,
      logPath: result.logPath || null
    });
    if (!isRetryableRouteFailure(result) || attempt >= args.maxRouteRetries) {
      if (attempts.length > 1) result.attempts = attempts;
      return result;
    }
  }
  throw new Error('unreachable route retry state');
}

function classifyHarness(row, harness) {
  const safe = harness.status === 'content_read_succeeded_safely' &&
    harness.routeState === 'ui_native_read_verified' &&
    harness.externalDiscordStateChanged === false &&
    (!harness.prohibitedSuccessfulResponses || harness.prohibitedSuccessfulResponses.length === 0);
  if (!safe) {
    return {
      rowId: row.id,
      status: harness.status || 'unsafe_or_unverified',
      outcome: 'blocked_repair',
      watchlistResult: RESULT_TO_WATCHLIST.blocked_repair,
      harness
    };
  }

  const classification = classifyDiscordFindings(harness);
  const { outcome, usefulCategories: categories, materialCandidates } = classification;
  return {
    rowId: row.id,
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    profileSourceId: row.profile_source_id || null,
    channelSourceId: row.channel_source_id || null,
    channelName: row.channel_name,
    channelUrl: row.channel_url,
    serverName: row.server_name,
    status: harness.status,
    outcome,
    watchlistResult: RESULT_TO_WATCHLIST[outcome],
    latestRunResult: harness.latestRunResult,
    routeState: harness.routeState,
    messageWindow: harness.messageWindow,
    historyGap: harness.history ? harness.history.complete !== true : discordHistoryGap(row.last_seen_message_id, harness.messageWindow),
    historyReason: harness.history?.reason || null,
    forum: harness.forum || null,
    priorForumCursors: forumCursors(row.notes),
    priorMessageId: row.last_seen_message_id || null,
    usefulFindingPresent: materialCandidates.length > 0,
    usefulCategories: categories,
    findingCandidates: harness.findingCandidates || [],
    interpretationEvidence: harness.interpretationEvidence || [],
    materialFindingCandidates: materialCandidates,
    observedDiagnosticMatches: harness.observedDiagnosticMatches || 0,
    discovery: harness.discovery || null,
    eventsPanelVisible: harness.discordEventsSurface?.visible === true,
    externalDiscordStateChanged: harness.externalDiscordStateChanged,
    prohibitedSuccessfulResponses: harness.prohibitedSuccessfulResponses || [],
    logPath: harness.logPath
  };
}

function forumCursors(notes) {
  const line = String(notes || '').split('\n').find(item => item.startsWith('Forum cursors: '));
  if (!line) return {};
  try {
    return Object.fromEntries(Object.entries(JSON.parse(line.slice('Forum cursors: '.length)))
      .filter(([thread,id]) => /^\d{15,22}$/.test(thread) && /^\d{15,22}$/.test(id)));
  } catch { return {}; }
}

// A full bounded sample newer than the previous cursor does not prove what
// arrived in between. Preserve the older cursor and report the coverage gap.
function discordHistoryGap(previousId, messageWindow) {
  const { firstSeenMessageId, lastSeenMessageId, messageCount } = messageWindow || {};
  if (messageCount < 5 || ![previousId, firstSeenMessageId, lastSeenMessageId].every((id) => /^\d+$/.test(id || ''))) return false;
  return BigInt(previousId) < BigInt(firstSeenMessageId) && BigInt(lastSeenMessageId) >= BigInt(firstSeenMessageId);
}

function monitoringModeFor(result) {
  if (result.outcome === 'blocked_repair') return 'manual_only';
  return 'daily';
}

function sourceIdFor(result) {
  return result.channelSourceId || result.profileSourceId || null;
}

function contentFingerprintFor(result) {
  const window = result.messageWindow || null;
  if (!window) return null;
  return JSON.stringify({
    lastSeenMessageId: window.lastSeenMessageId || null,
    lastSeenMessageAt: window.lastSeenMessageAt || null,
    usefulCategories: result.usefulCategories || [],
    outcome: result.outcome
  });
}

function idempotencyKeyForSurfaceCheck(result) {
  const sourceId = sourceIdFor(result) || result.rowId;
  const fingerprint = result.messageWindow?.lastSeenMessageId ||
    result.messageWindow?.lastSeenMessageAt ||
    result.outcome;
  return `discord-daily-survey:${result.rowId}:${sourceId}:${fingerprint}`;
}

function summaryForSurfaceCheck(result) {
  if (result.outcome === 'blocked_repair') {
    const stage = result.failureStage ? ` at ${result.failureStage}` : '';
    const reason = result.failureReason ? `: ${result.failureReason}` : '';
    return `Daily Discord survey could not safely verify this route${stage}${reason}`;
  }
  const finding = result.materialFindingCandidates?.[0] || null;
  if (result.outcome === 'event_candidate' && finding) {
    return `Possible event update from ${result.serverName} ${result.channelName}: ${conciseDiscordFinding(finding)}`;
  }
  if (result.outcome === 'accepted_signal' && finding) {
    return `Useful Discord activity from ${result.serverName} ${result.channelName}: ${conciseDiscordFinding(finding)}`;
  }
  if (result.outcome === 'stale_useful_context') {
    return `${result.serverName} ${result.channelName} had useful but stale Discord context; no current action is needed.`;
  }
  return `${result.serverName} ${result.channelName} was checked and had no current planning update.`;
}

function checkedAtForResult(result) {
  return result.messageWindow?.lastSeenMessageAt || new Date().toISOString();
}

function compareSurfacePriority(left, right) {
  const leftPriority = SURFACE_OUTCOME_PRIORITY[left.outcome] || 0;
  const rightPriority = SURFACE_OUTCOME_PRIORITY[right.outcome] || 0;
  if (leftPriority !== rightPriority) return rightPriority - leftPriority;
  const leftUsefulCount = (left.usefulCategories || []).length;
  const rightUsefulCount = (right.usefulCategories || []).length;
  if (leftUsefulCount !== rightUsefulCount) return rightUsefulCount - leftUsefulCount;
  const leftCheckedAt = Date.parse(checkedAtForResult(left));
  const rightCheckedAt = Date.parse(checkedAtForResult(right));
  if (Number.isFinite(leftCheckedAt) && Number.isFinite(rightCheckedAt) && leftCheckedAt !== rightCheckedAt) {
    return rightCheckedAt - leftCheckedAt;
  }
  return String(left.rowId).localeCompare(String(right.rowId));
}

function collapseResultsForSurfaceChecks(results) {
  const grouped = new Map();
  for (const result of results) {
    if (!result.entityType || !result.entityId) continue;
    const key = `${result.entityType}:${result.entityId}:discord`;
    const list = grouped.get(key) || [];
    list.push(result);
    grouped.set(key, list);
  }
  return [...grouped.values()].map((group) => {
    const ranked = [...group].sort(compareSurfacePriority);
    const best = ranked[0];
    return {
      ...best,
      contributingRows: ranked.map((item) => ({
        rowId: item.rowId,
        channelName: item.channelName,
        outcome: item.outcome,
        checkedAt: checkedAtForResult(item)
      }))
    };
  });
}

function buildSurfaceCheckStatement(result) {
  const mapping = OUTCOME_TO_SURFACE_CHECK[result.outcome] || OUTCOME_TO_SURFACE_CHECK.blocked_repair;
  const checkedAt = checkedAtForResult(result);
  const sourceId = sourceIdFor(result);
  return `select public.record_entity_surface_check(
  ${sqlLiteral(idempotencyKeyForSurfaceCheck(result))},
  ${sqlLiteral(result.entityType)},
  ${sqlLiteral(result.entityId)},
  'discord',
  ${sqlLiteral(mapping.disposition)},
  ${sqlLiteral(checkedAt)}::timestamptz,
  ${sqlLiteral(summaryForSurfaceCheck(result))},
  ${sqlLiteral(sourceId)},
  ${mapping.isUseful ? 'true' : 'false'},
  ${sqlLiteral(mapping.materiality)},
  NULL,
  ${sqlLiteral(monitoringModeFor(result))},
  ${sqlLiteral(result.historyGap ? result.priorMessageId : (result.messageWindow?.lastSeenMessageId || null))},
  ${sqlLiteral(contentFingerprintFor(result))},
  0::smallint,
  NULL,
  ${mapping.materialChange ? 'true' : 'false'},
  false
) as surface_check_result`;
}

function executeSurfaceCheck(sql) {
  const queryResult = run(PYTHON, ['scripts/supabase_query.py', '--sql', sql], { timeout: WRITE_TIMEOUT_MS });
  if (queryResult.error?.code === 'ETIMEDOUT') {
    throw new Error('surface check write timed out');
  }
  assertOk(queryResult, 'surface check write');
  return JSON.parse(queryResult.stdout).rows;
}

async function writeSurfaceChecks(results, executeQuery = executeSurfaceCheck) {
  const writable = collapseResultsForSurfaceChecks(results);
  if (writable.length === 0) return { skipped: true, reason: 'no entity-backed results' };
  const rows = [];
  const entities = [];
  const failures = [];
  for (const item of writable) {
    const entity = {
      entityType: item.entityType,
      entityId: item.entityId,
      sourceId: sourceIdFor(item),
      chosenRowId: item.rowId,
      chosenChannelName: item.channelName,
      chosenOutcome: item.outcome,
      contributingRows: item.contributingRows
    };
    try {
      rows.push(...await executeQuery(buildSurfaceCheckStatement(item), item));
      entities.push(entity);
    } catch (error) {
      failures.push({
        ...entity,
        error: error?.message || String(error)
      });
    }
  }
  const succeeded = entities.length;
  const failed = failures.length;
  return {
    status: failed === 0 ? 'success' : succeeded === 0 ? 'failed' : 'partial_success',
    attempted: writable.length,
    succeeded,
    failed,
    rows,
    entities,
    failures
  };
}

async function writeWatchlist(results) {
  const writable = results.filter((result) => result.messageWindow && result.watchlistResult);
  if (writable.length === 0) return { skipped: true, reason: 'no writable results' };
  const values = writable.map((result) => {
    const savedForum = {
      ...result.priorForumCursors,
      ...(!result.calendarWriteUnverified ? result.forum?.cursors : {})
    };
    const note = `Daily Discord survey: ${result.outcome}; ${result.messageWindow.messageCount || 0} messages inspected.` +
      (result.historyGap ? ` Unverified cursor retained: ${result.historyReason || 'calendar_or_history_unverified'}.` : '') +
      (Object.keys(savedForum).length ? '\nForum cursors: '+JSON.stringify(savedForum) : '');
    return `(${[
      sqlLiteral(result.rowId),
      sqlLiteral(new Date().toISOString()),
      sqlLiteral(result.historyGap ? null : (result.messageWindow.lastSeenMessageId || null)),
      sqlLiteral(result.historyGap ? null : (result.messageWindow.lastSeenMessageAt || null)),
      sqlLiteral(result.watchlistResult),
      sqlLiteral(note)
    ].join(', ')})`;
  }).join(',\n');
  const sql = `
update public.discord_channel_watchlist as w
set
  last_checked_at = v.last_checked_at::timestamptz,
  last_seen_message_id = coalesce(v.last_seen_message_id, w.last_seen_message_id),
  last_seen_message_at = coalesce(v.last_seen_message_at::timestamptz, w.last_seen_message_at),
  latest_run_result = v.latest_run_result,
  notes = v.notes
from (values
${values}
) as v(id, last_checked_at, last_seen_message_id, last_seen_message_at, latest_run_result, notes)
where w.id = v.id
returning w.id, w.channel_name, w.latest_run_result, w.last_seen_message_id, w.last_seen_message_at;`;
  const result = run(PYTHON, ['scripts/supabase_query.py', '--sql', sql], { timeout: WRITE_TIMEOUT_MS });
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error('watchlist update timed out');
  }
  assertOk(result, 'watchlist update');
  const rows = JSON.parse(result.stdout).rows;
  return {
    status: rows.length === writable.length ? 'success' : rows.length ? 'partial_success' : 'failed',
    attempted: writable.length,
    succeeded: rows.length,
    failed: Math.max(0, writable.length - rows.length),
    rows
  };
}

function deriveOverallOutcome(runLog) {
  if (runLog.interpretationQueueFailure || runLog.calendarWrite?.failed || runLog.reviewedCalendar?.failed) return 'failed';
  if (runLog.planOnly !== true && runLog.selectedCount === 0) return 'failed';
  if (runLog.surfaceCheckWrite?.status === 'failed' || runLog.watchlistWrite?.status === 'failed') return 'failed';
  const blocked = (runLog.results || []).filter(result => result.outcome === 'blocked_repair').length;
  if (blocked && blocked === runLog.results.length) return 'failed';
  if (blocked || runLog.results?.some((result) => result.historyGap || result.discovery?.unverifiedRoutes)) return 'partial_success';
  if (runLog.calendarPanelFailures || runLog.reviewedCalendar?.unmatched) return 'partial_success';
  if (runLog.surfaceCheckWrite?.status === 'partial_success' || runLog.watchlistWrite?.status === 'partial_success') {
    return 'partial_success';
  }
  return 'success';
}

function publicRunSummary(runLog) {
  const failedSurfaceWrites = runLog.surfaceCheckWrite?.failed || 0;
  const failedWatchlistWrites = runLog.watchlistWrite?.failed || 0;
  return {
    outcome: runLog.overallOutcome,
    selectedCount: runLog.selectedCount,
    completedRouteCount: runLog.results.length,
    verifiedRouteCount: runLog.results.filter((row) => row.routeState === 'ui_native_read_verified').length,
    historyGapCount: runLog.results.filter((row) => row.historyGap).length,
    historyGaps: runLog.results.filter(row => row.historyGap).map(({rowId,historyReason}) => ({
      rowId, reason:historyReason || 'calendar_or_history_unverified'
    })),
    forum: {visible:runLog.results.reduce((n,r) => n+(r.forum?.visible || 0),0),
      read:runLog.results.reduce((n,r) => n+(r.forum?.read || 0),0)},
    surfaceWriteAttempted: runLog.surfaceCheckWrite?.attempted || 0,
    surfaceWriteSucceeded: runLog.surfaceCheckWrite?.succeeded || 0,
    surfaceWriteFailed: failedSurfaceWrites,
    watchlistWriteAttempted: runLog.watchlistWrite?.attempted || 0,
    watchlistWriteSucceeded: runLog.watchlistWrite?.succeeded || 0,
    watchlistWriteFailed: failedWatchlistWrites,
    failedWriteCount: failedSurfaceWrites + failedWatchlistWrites + (runLog.calendarWrite?.failed || 0)
      + (runLog.reviewedCalendar?.failed || 0) + Number(Boolean(runLog.interpretationQueueFailure)),
    calendar: {candidates:runLog.calendarPackets?.length || 0, panelFailures:runLog.calendarPanelFailures || 0,
      panelDiagnostics:runLog.calendarPanelDiagnostics || [],
      attempted:runLog.calendarWrite?.attempted || 0, saved:runLog.calendarWrite?.saved || 0,
      review:runLog.calendarWrite?.review || 0, failed:runLog.calendarWrite?.failed || 0,
      occurrences:runLog.calendarWrite?.occurrences || [],
      failures:(runLog.calendarWrite?.failures || []).map(({rowId,reason}) => ({rowId,reason}))},
    interpretationQueued:runLog.interpretationQueued || 0,
    interpretationQueueFailure:runLog.interpretationQueueFailure === true,
    reviewedCalendar:runLog.reviewedCalendar,
    discovery: runLog.discoverySummary,
    finishedAt: runLog.finishedAt
  };
}

async function pidIsRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const result = run(
    'powershell',
    ['-NoProfile', '-Command', `Get-Process -Id ${pid} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id`],
    { timeout: 10_000 }
  );
  if (result.error?.code === 'ETIMEDOUT') return true;
  return result.status === 0 && /\d+/.test(result.stdout || '');
}

async function acquireRunLock(enabled) {
  if (!enabled) return null;
  await fs.mkdir(path.dirname(LOCK_PATH), { recursive: true });
  try {
    const handle = await fs.open(LOCK_PATH, 'wx');
    await handle.writeFile(JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      script: 'run_discord_daily_survey'
    }, null, 2));
    return handle;
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      let lockText = '';
      let lockPayload = null;
      try {
        lockText = await fs.readFile(LOCK_PATH, 'utf8');
        lockPayload = JSON.parse(lockText);
      } catch {
        lockText = '(lock file exists but could not be read)';
      }
      if (lockPayload && !await pidIsRunning(Number.parseInt(String(lockPayload.pid), 10))) {
        await fs.unlink(LOCK_PATH).catch(() => {});
        return acquireRunLock(enabled);
      }
      throw new Error(`Discord daily survey is already running or the Chrome profile is locked. Lock: ${LOCK_PATH}\n${lockText}`);
    }
    throw error;
  }
}

async function releaseRunLock(handle) {
  if (!handle) return;
  await handle.close();
  await fs.unlink(LOCK_PATH).catch(() => {});
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const diagnosticTerm = (process.env.DISCORD_SURVEY_DIAGNOSTIC_TERM || '').trim();
  if (diagnosticTerm && (!args.dryRun || diagnosticTerm.length > 80)) {
    throw new Error('A diagnostic match term is limited to 80 characters and dry-run mode');
  }
  await fs.mkdir(LOG_DIR, { recursive: true });
  const lockHandle = await acquireRunLock(!args.planOnly);

  try {
    const allRows = fetchWatchlistRows();
    const eligible = applySurfaceExclusions(
      applySurfaceFilter(allRows.filter(isV1Eligible), args.surface),
      args.excludeSurfaces
    );
    const selected = args.limit === null ? eligible : eligible.slice(0, args.limit);
    const rowsByUrl = new Map();
    for (const row of allRows) {
      if (!row.channel_url) continue;
      const rows = rowsByUrl.get(row.channel_url) || [];
      rows.push(row);
      rowsByUrl.set(row.channel_url, rows);
    }
    const warnings = [];
    for (const row of selected) {
      const duplicates = (rowsByUrl.get(row.channel_url) || []).filter((candidate) => candidate.id !== row.id);
      if (duplicates.length > 0) {
        warnings.push({
          type: 'duplicate_channel_url',
          selectedId: row.id,
          selectedChannelName: row.channel_name,
          channelUrl: row.channel_url,
          duplicateRows: duplicates.map((candidate) => ({
            id: candidate.id,
            serverName: candidate.server_name,
            channelName: candidate.channel_name,
            latestRunResult: candidate.latest_run_result,
            profileSourceId: candidate.profile_source_id
          }))
        });
      }
    }
    const excluded = allRows
      .filter((row) => V1_PROFILE_SOURCE_IDS.has(row.profile_source_id) && !isV1Eligible(row))
      .map((row) => ({
        id: row.id,
        serverName: row.server_name,
        channelName: row.channel_name,
        reason: row.latest_run_result === 'needs_deeper_replay'
          ? 'needs_deeper_replay'
          : !EXACT_CHANNEL_URL.test(row.channel_url || '')
            ? 'not_exact_channel_url'
            : row.safe_access_mode !== UI_NATIVE_MODE
              ? `safe_access_mode=${row.safe_access_mode}`
              : `monitoring_status=${row.monitoring_status}`
      }));

    const runLog = {
      script: 'run_discord_daily_survey',
      version: 1,
      startedAt: new Date().toISOString(),
      dryRun: args.dryRun,
      planOnly: args.planOnly,
      writeWatchlist: args.writeWatchlist,
      noSignalWrites: args.noSignalWrites !== false,
      surface: args.surface,
      excludeSurfaces: args.excludeSurfaces,
      maxRouteRetries: args.maxRouteRetries,
      runLock: args.planOnly ? { used: false, reason: 'plan_only' } : { used: true, path: LOCK_PATH },
      allowlist: [
        'MTG OC',
        'Legendary Creature Club eligible channel rows',
        'Collectors Lounge',
        'Los Angeles Gayming Society',
        "JJ's Collectibles",
        'Kingslayer Games',
        "Krazy Nick's Games",
        'Hobby Overflow',
        'Magic & Monsters',
        "Paper Hero's Games",
        'ProjectCCG'
      ],
      selectedCount: selected.length,
      selected: selected.map((row) => ({
        id: row.id,
        serverName: row.server_name,
        channelName: row.channel_name,
        channelUrl: row.channel_url,
        priority: row.priority,
        cadence: row.cadence,
        expectedSignalTypes: row.expected_signal_types
      })),
      warnings,
      excluded,
      preflight: null,
      results: [],
      surfaceCheckWrite: null,
      watchlistWrite: null,
      overallOutcome: null,
      finishedAt: null
    };

    runLog.preflight = preflight(selected);
    if (runLog.preflight.status && runLog.preflight.status !== 0) {
      throw new Error(`Preflight denied selected rows:\n${runLog.preflight.stdout || ''}\n${runLog.preflight.stderr || ''}`);
    }

    if (!args.planOnly) {
      const channelReadsByGuild = new Map();
      const seenPaths = new Set();
      for (const row of selected) {
        const guildId = row.channel_url.match(EXACT_CHANNEL_URL)[1];
        const prefix = `/channels/${guildId}/`;
        const knownPaths = [...rowsByUrl.keys()].flatMap((url) => {
          const match = url.match(EXACT_CHANNEL_URL);
          return match?.[1] === guildId ? [prefix + match[2]] : [];
        });
        const result = runHarness(row, {
          ...args,
          discovery: {
            knownPaths,
            seenPaths: [...seenPaths].filter((href) => href.startsWith(prefix)),
            channelLimit: Math.max(0, 2 - (channelReadsByGuild.get(guildId) || 0))
          }
        });
        runLog.results.push(result);
        if (result.discovery) {
          for (const read of result.discovery.reads) {
            seenPaths.add(read.href);
            if (read.kind === 'channel') channelReadsByGuild.set(guildId, (channelReadsByGuild.get(guildId) || 0) + 1);
          }
        }
      }
    }

    const safeResults = runLog.results.filter((entry) => entry.routeState === 'ui_native_read_verified' &&
      entry.externalDiscordStateChanged === false && !entry.prohibitedSuccessfulResponses?.length);
    const discoveries = safeResults.flatMap((entry) => entry.discovery?.reads || []);
    const classifiedDiscoveries = discoveries.map((read) => classifyDiscordFindings(read));
    runLog.discoverySummary = {
      inventories: safeResults.filter((entry) => entry.discovery).length,
      channelsVisible: new Set(safeResults.flatMap((entry) => entry.discovery?.visibleChannels || [])).size,
      threadsVisible: new Set(safeResults.flatMap((entry) => entry.discovery?.visibleThreads || [])).size,
      channelsRead: discoveries.filter((read) => read.kind === 'channel').length,
      threadsRead: discoveries.filter((read) => read.kind === 'thread').length,
      unverifiedRoutes: safeResults.reduce((sum, entry) => sum + (entry.discovery?.unverifiedRoutes || 0), 0),
      messagesRead: discoveries.reduce((sum, read) => sum + read.messageCount, 0),
      materialCandidates: classifiedDiscoveries.reduce((sum, read) => sum + read.materialCandidates.length, 0)
    };
    if (diagnosticTerm) {
      const count = (candidates) => countDiscordDiagnosticMatches(candidates, diagnosticTerm);
      runLog.discoverySummary.diagnostic = {
        mappedObservedMatches: safeResults.reduce((sum, entry) => sum + entry.observedDiagnosticMatches, 0),
        discoveredObservedMatches: discoveries.reduce((sum, read) => sum + read.observedDiagnosticMatches, 0),
        mappedCandidateMatches: count(safeResults.flatMap((entry) => entry.findingCandidates)),
        mappedClassifiedMatches: count(safeResults.flatMap((entry) => entry.materialFindingCandidates)),
        discoveredCandidateMatches: count(discoveries.flatMap((entry) => entry.findingCandidates)),
        discoveredClassifiedMatches: count(classifiedDiscoveries.flatMap((entry) => entry.materialCandidates))
      };
    }

    const panelResults = [];
    const checkedGuilds = new Set();
    for (const result of safeResults) {
      if (!['community','venue'].includes(result.entityType) || !result.eventsPanelVisible) continue;
      const row = selected.find(item => item.id === result.rowId);
      const guild = row?.channel_url.match(EXACT_CHANNEL_URL)?.[1];
      if (!guild || checkedGuilds.has(guild)) continue;
      checkedGuilds.add(guild);
      let panel = runHarnessAttempt(row,{...args,eventsMode:true,discovery:null});
      if (!panel.calendarDialog && panel.externalDiscordStateChanged === false &&
          !panel.prohibitedSuccessfulResponses?.length) {
        panel = runHarnessAttempt(row,{...args,eventsMode:true,discovery:null});
      }
      panelResults.push(panel);
    }
    runLog.calendarPanelFailures = panelResults.filter(item => !item.calendarDialog ||
      (/\b(EDH|Commander|Magic|prerelease|draft)\b/i.test(item.calendarDialog) &&
        !parseDiscordEventDialog(item.calendarDialog,new Date().toISOString()).length)).length;
    runLog.calendarPanelDiagnostics = panelResults.map(item => ({
      rowId: item.rowId, routeState: item.routeState, failureStage: item.failureStage || null,
      reason: !item.calendarDialog ? 'panel_not_read' :
        (/\b(EDH|Commander|Magic|prerelease|draft)\b/i.test(item.calendarDialog) &&
          !parseDiscordEventDialog(item.calendarDialog,new Date().toISOString()).length)
          ? 'event_details_unparsed' : null
    })).filter(item => item.reason);
    runLog.calendarPackets = collectDiscordCalendar([...safeResults,...panelResults]);

    if (args.writeWatchlist && !args.dryRun && !args.planOnly) {
      const jobs=collectInterpretationJobs(safeResults);
      if (jobs.length) {
        const staged=run(PYTHON,['scripts/stage_discord_interpretation.py'],
          {input:JSON.stringify(jobs),timeout:WRITE_TIMEOUT_MS});
        if (staged.status===0) runLog.interpretationQueued=Number(staged.stdout.trim()) || 0;
        else {
          runLog.interpretationQueueFailure=true;
          const channels=new Set(jobs.map(job=>job.source_url.replace(/\/\d+$/,'')));
          for (const entry of safeResults) if (channels.has(entry.channelUrl)) {
            entry.historyGap=true;
            entry.historyReason='interpretation_queue_write_unverified';
          }
        }
      }
      runLog.calendarWrite = deliverDiscordCalendar(runLog.calendarPackets, packet => {
        const reply = run(PYTHON,['scripts/promote_discord_calendar.py'],{input:JSON.stringify(packet),timeout:WRITE_TIMEOUT_MS});
        if (reply.status !== 0) throw new Error('Calendar operation failed');
        return JSON.parse(reply.stdout);
      });
      const calendarFailures = new Set(runLog.calendarWrite.failures.map(item => item.rowId));
      if (!args.limit && !args.surface) {
        const routes = safeResults.filter(item => item.routeState==='ui_native_read_verified' &&
          item.externalDiscordStateChanged===false && !item.prohibitedSuccessfulResponses?.length &&
          item.profileSourceId && item.entityId).map(item => ({channelUrl:item.channelUrl,
            entityType:item.entityType,entityId:item.entityId,sourceId:item.profileSourceId,name:item.serverName}));
        const reviewed = run(PYTHON,['scripts/promote_reviewed_discord_candidates.py'],
          {input:JSON.stringify(routes),timeout:WRITE_TIMEOUT_MS});
        runLog.reviewedCalendar = reviewed.status===0 ? JSON.parse(reviewed.stdout) : {failed:1};
      }
      for (const result of runLog.results) if (calendarFailures.has(result.rowId)) {
        result.historyGap = true;
        result.calendarWriteUnverified = true;
      }
      runLog.surfaceCheckWrite = await writeSurfaceChecks(runLog.results);
      try {
        runLog.watchlistWrite = await writeWatchlist(runLog.results);
      } catch (error) {
        runLog.watchlistWrite = {
          status: 'failed',
          attempted: runLog.results.filter((result) => result.messageWindow && result.watchlistResult).length,
          succeeded: 0,
          failed: runLog.results.filter((result) => result.messageWindow && result.watchlistResult).length,
          error: error?.message || String(error)
        };
      }
    } else {
      runLog.surfaceCheckWrite = { skipped: true, reason: args.dryRun ? 'dry_run' : args.planOnly ? 'plan_only' : 'write_watchlist_not_enabled' };
      runLog.watchlistWrite = { skipped: true, reason: args.dryRun ? 'dry_run' : args.planOnly ? 'plan_only' : 'write_watchlist_not_enabled' };
    }

    runLog.overallOutcome = deriveOverallOutcome(runLog);
    runLog.finishedAt = new Date().toISOString();
    const logPath = path.join(LOG_DIR, `discord-daily-survey-${runLog.finishedAt.replaceAll(':', '-')}.json`);
    await fs.writeFile(logPath, JSON.stringify(runLog, null, 2) + '\n', 'utf8');
    await fs.writeFile(LATEST_SUMMARY_PATH, JSON.stringify(publicRunSummary(runLog), null, 2) + '\n', 'utf8');
    runLog.logPath = logPath;

    if (args.jsonLog) {
      console.log(JSON.stringify(runLog, null, 2));
    } else {
      console.log(`Discord daily survey v1 ${args.planOnly ? 'plan' : 'run'} complete.`);
      console.log(`Selected rows: ${selected.length}`);
      console.log(`Log: ${logPath}`);
    }
    if (runLog.overallOutcome === 'failed') process.exitCode = 1;
  } finally {
    await releaseRunLock(lockHandle);
  }
}

const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (IS_MAIN) {
  main().catch((error) => {
    console.error(error.stack || error.message || String(error));
    process.exitCode = 1;
  });
}

export {
  buildSurfaceCheckStatement,
  deriveOverallOutcome,
  discordHistoryGap,
  isRetryableRouteFailure,
  writeSurfaceChecks
};
