import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { isDiscordLoginUrl, shouldSaveDiscordSession } from './discord_session_safety.mjs';
import { chooseDiscordDiscoveryRoutes, countDiscordDiagnosticMatches } from './lib/discord_route_discovery.mjs';
import { newHistoryProof } from './lib/discord_history.mjs';

import {
  assertDiscordReadOnlyState,
  classifyDiscordBlockedRequest,
  extractDiscordVisibleMessages,
  installDiscordReadOnlyGuards,
  isDiscordMutationRequest,
  readDiscordShellSafetyState
} from './discord_readonly_guard.mjs';

const require = createRequire(import.meta.url);
const nodeModules = process.env.CODEX_NODE_MODULES;
if (!nodeModules) throw new Error('CODEX_NODE_MODULES is required');
const { chromium } = require(path.join(nodeModules, 'playwright'));

const targetUrl = process.argv[2];
const mode = process.argv[3] || 'shell';
const serverName = process.argv[4] || '';
const folderName = process.argv[5] || '';
const channelName = process.argv[6] || '';
const maxVisibleMessages = Number.parseInt(process.argv[7] || '5', 10);
const passMode = process.argv[8] || 'routine_survey';
const maxReadWindows = Number.parseInt(process.argv[9] || '1', 10);
const discovery = JSON.parse(process.argv[10] || 'null');
const savedMessageId = process.argv[11] || null;
const savedForumCursors = JSON.parse(process.argv[12] || '{}');
const routeTimeoutMs = Number(process.argv[13] || 0);
const routeStartedAt = performance.now();
// Reserve enough of the caller's existing timeout to close the browser and
// retain a sanitized result rather than letting the process die mid-read.
const canCatchUp = () => routeTimeoutMs > 0 && performance.now() - routeStartedAt < routeTimeoutMs - 10_000;
const diagnosticTerm = (process.env.DISCORD_SURVEY_DIAGNOSTIC_TERM || '').trim();
const targetRoute = targetUrl?.match(/^https:\/\/discord(app)?\.com\/channels\/(\d+)\/(\d+)$/i);
if (!targetRoute) throw new Error('Pass one exact mapped Discord channel URL');
if (!['shell', 'content', 'events'].includes(mode)) throw new Error('Mode must be shell, content, or events');
if (!Number.isInteger(maxVisibleMessages) || maxVisibleMessages < 1 || maxVisibleMessages > 5) {
  throw new Error('Visible message limit must be an integer from 1 through 5');
}
if (!Number.isInteger(maxReadWindows) || maxReadWindows < 1 || maxReadWindows > 10) {
  throw new Error('Read window limit must be an integer from 1 through 10');
}
if (!['route_discovery', 'routine_survey'].includes(passMode)) {
  throw new Error('Pass mode must be route_discovery or routine_survey');
}

const expectedRoute = { guildId: targetRoute[2], channelId: targetRoute[3] };
const homeUrl = 'https://discord.com/channels/@me';
const workspaceRoot = path.resolve('work/discord-readonly');
const profileDir = process.env.DISCORD_READONLY_PROFILE_DIR
  ? path.resolve(process.env.DISCORD_READONLY_PROFILE_DIR)
  : path.join(workspaceRoot, 'profile');
const storageStatePath = process.env.DISCORD_READONLY_STORAGE_STATE_PATH
  ? path.resolve(process.env.DISCORD_READONLY_STORAGE_STATE_PATH)
  : path.join(workspaceRoot, 'storage-state.json');
const logDir = path.join(workspaceRoot, 'logs');
const screenshotDir = path.join(workspaceRoot, 'screenshots');
await fs.mkdir(profileDir, { recursive: true });
await fs.mkdir(logDir, { recursive: true });
await fs.mkdir(screenshotDir, { recursive: true });
const profileMetadata = await fs.stat(profileDir);

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function hydrateStorageStateFromEnvIfNeeded() {
  const envStorageState = process.env.DISCORD_READONLY_STORAGE_STATE_JSON;
  if (!envStorageState || await readJsonIfExists(storageStatePath)) {
    return { source: await readJsonIfExists(storageStatePath) ? 'local_file' : 'none' };
  }
  await fs.writeFile(storageStatePath, `${envStorageState.trim()}\n`, 'utf8');
  return { source: 'env_secret' };
}

async function restoreStorageState(context) {
  const savedState = await readJsonIfExists(storageStatePath);
  if (!savedState) {
    return {
      storageStatePath,
      restoredCookieCount: 0,
      restoredOriginCount: 0,
      restoredLocalStorageItemCount: 0
    };
  }
  if (savedState.cookies?.length) {
    await context.addCookies(savedState.cookies);
  }
  const origins = Array.isArray(savedState.origins) ? savedState.origins : [];
  if (origins.length) {
    await context.addInitScript((savedOrigins) => {
      const match = savedOrigins.find((origin) => origin.origin === window.location.origin);
      if (!match?.localStorage?.length) return;
      for (const item of match.localStorage) {
        try {
          window.localStorage.setItem(item.name, item.value);
        } catch {
          // Ignore restore failures for individual storage keys.
        }
      }
    }, origins);
  }
  return {
    storageStatePath,
    restoredCookieCount: savedState.cookies?.length || 0,
    restoredOriginCount: origins.length,
    restoredLocalStorageItemCount: origins.reduce((total, origin) => total + (origin.localStorage?.length || 0), 0)
  };
}

async function saveStorageState(context) {
  let storageState;
  try {
    storageState = await context.storageState({ indexedDB: true });
  } catch {
    storageState = await context.storageState();
  }
  await fs.writeFile(storageStatePath, `${JSON.stringify(storageState, null, 2)}\n`, 'utf8');
  const origins = Array.isArray(storageState.origins) ? storageState.origins : [];
  return {
    storageStatePath,
    savedCookieCount: storageState.cookies?.length || 0,
    savedOriginCount: origins.length,
    savedLocalStorageItemCount: origins.reduce((total, origin) => total + (origin.localStorage?.length || 0), 0)
  };
}

// Unlike the cold-link guard, this selector does not disable every button.
// It disables message/content mutation surfaces while the runner exposes only
// three ID-proven navigation clicks: folder, guild, and channel.
const uiNativeMutationSelector = [
  '[data-message-composer]',
  '[class*="channelTextArea" i]',
  '[contenteditable="true"]',
  '[role="textbox"]',
  '[data-slate-editor="true"]',
  'textarea',
  'input',
  '[role="main"] button:not([data-discord-readonly-nav-target="events"])',
  'main button:not([data-discord-readonly-nav-target="events"])',
  '[id^="chat-messages-"] button',
  '[aria-label*="Messages" i] button',
  '[aria-label*="Send" i]',
  '[aria-label*="Reply" i]',
  '[aria-label*="React" i]',
  '[aria-label*="Reaction" i]',
  '[aria-label*="Upload" i]',
  '[aria-label*="Attach" i]',
  '[aria-label*="Join" i]',
  '[aria-label*="Invite" i]',
  '[aria-label*="Role" i]',
  '[aria-label*="Settings" i]'
].join(',');

const browserExecutable = process.env.DISCORD_PROOF_BROWSER ||
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const networkBlocks = [];
const prohibitedResponses = [];
const startedAt = new Date().toISOString();
let requestStage = 'context_initialization';

const result = {
  test: 'discord-readonly-ui-native-navigation',
  mode,
  passMode,
  maxVisibleMessages,
  maxReadWindows,
  startedAt,
  homeUrl,
  targetUrl,
  expectedRoute,
  serverName,
  folderName,
  channelName,
  dedicatedProfileUsed: true,
  configuredProfilePath: profileDir,
  storageStatePath,
  storageStateHydration: null,
  storageStateRestore: null,
  storageStateSave: null,
  profilePersistenceExpected: true,
  profileDirectoryCreatedAt: profileMetadata.birthtime.toISOString(),
  profileDirectoryLastModifiedAtStart: profileMetadata.mtime.toISOString(),
  viewport: { width: 1440, height: 900 },
  accessModality: 'discord_home_then_structural_sidebar_navigation',
  coldDeepLinkUsed: false,
  typingOrPastingUsed: false,
  keyboardNavigationUsed: false,
  coordinateGuessingUsed: false,
  messageAreaInteractionUsed: false,
  readOnlyHistoryTraversalUsed: false,
  contentWindows: [],
  messageContentInspected: false,
  discordEventsSurface: null,
  discordEventsWindow: null,
  externalDiscordStateChanged: false,
  folderExpansionRequired: false,
  stages: [],
  blockedRequests: [],
  blockedExpectedAcks: [],
  blockedExpectedClientSettings: [],
  routeState: 'blocked_for_this_run',
  longTermAccessModeChanged: false,
  latestRunResult: 'blocked_for_this_run',
  authenticatedShell: null,
  serverRailHydration: null,
  serverRailScreenshot: null,
  guildIndicatorBefore: null,
  guildIndicatorAfter: null,
  guildIndicatorUnchanged: null,
  prohibitedSuccessfulResponses: [],
  messageWindow: null,
  usefulFindingPresent: null,
  usefulCategories: [],
  findingCandidates: [],
  status: 'unknown',
  failureStage: null,
  failureReason: null
};

result.storageStateHydration = await hydrateStorageStateFromEnvIfNeeded();

const context = await chromium.launchPersistentContext(profileDir, {
  timezoneId: 'America/Los_Angeles',
  locale: 'en-US',
  headless: true,
  executablePath: browserExecutable,
  viewport: result.viewport,
  args: ['--no-proxy-server']
});

result.storageStateRestore = await restoreStorageState(context);

await installDiscordReadOnlyGuards(context, {
  guardVersion: 'discord-readonly-ui-native-v1',
  selector: uiNativeMutationSelector,
  networkBlocks,
  getRequestContext: () => requestStage
});

context.on('response', (response) => {
  const request = response.request();
  if (!isDiscordMutationRequest(response.url(), request.method())) return;
  prohibitedResponses.push({
    method: request.method().toUpperCase(),
    url: response.url(),
    status: response.status(),
    observedAt: new Date().toISOString()
  });
});

function isLurkerRequest(entry) {
  if (entry.method !== 'PUT') return false;
  try {
    const parsed = new URL(entry.url);
    return parsed.pathname === `/api/v9/guilds/${expectedRoute.guildId}/members/@me` &&
      parsed.searchParams.get('lurker') === 'true';
  } catch {
    return false;
  }
}

function isTelemetryOnly(entry) {
  try {
    return /\/api\/v\d+\/science(?:\/|$)/i.test(new URL(entry.url).pathname);
  } catch {
    return false;
  }
}

async function expectedAckIsRouteBound(page, entry) {
  const detail = classifyDiscordBlockedRequest(entry);
  if (detail.classification !== 'blocked_expected_ack') return false;
  // The Events modal can trigger a delayed ack for the already-proven guild
  // landing channel. It is still blocked on the wire.
  if (entry.requestContext === 'events_surface_navigation' && detail.channelId === result.guildLandingChannelId) {
    return page.evaluate(guildId => location.pathname.startsWith('/channels/' + guildId + '/'), expectedRoute.guildId);
  }
  if (!['server_selection', 'channel_selection', 'message_rendering', 'forum_navigation'].includes(entry.requestContext)) return false;
  if (entry.requestContext === 'forum_navigation' && result.provenForumChannelIds?.includes(detail.channelId)) {
    return page.evaluate(guildId => location.pathname.startsWith('/channels/' + guildId + '/'), expectedRoute.guildId);
  }
  // A delayed acknowledgement for the already-proven landing channel can
  // arrive while clicking into or rendering the mapped target. It remains
  // network-blocked and the recorded ID was proved in this one guild only.
  if (['channel_selection', 'message_rendering'].includes(entry.requestContext) &&
      detail.channelId === result.guildLandingChannelId) return true;
  return page.evaluate(({ guildId, channelId }) => {
    const current = location.pathname.match(/^\/channels\/(\d+)\/(\d+)/);
    if (current?.[1] === guildId && current?.[2] === channelId) return true;
    return Boolean(document.querySelector(`a[href="/channels/${guildId}/${channelId}"]`));
  }, { guildId: expectedRoute.guildId, channelId: detail.channelId });
}

function expectedClientSettingIsNavigationBound(entry) {
  const detail = classifyDiscordBlockedRequest(entry);
  return detail.classification === 'blocked_expected_client_setting';
}

async function readGuildIndicator(page) {
  return page.evaluate((guildId) => {
    const target = document.querySelector(`[role="treeitem"][data-list-item-id="guildsnav___${guildId}"]`) ||
      document.querySelector(`a[href^="/channels/${guildId}"]`);
    if (!target) return { observable: false };
    const labels = [...target.querySelectorAll('[aria-label], [title], [role="status"]')]
      .map((element) => element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent || '')
      .map((value) => value.replace(/\s+/g, ' ').trim())
      .filter((value) => /unread|mention|\b\d+\b/i.test(value))
      .slice(0, 10);
    return {
      observable: true,
      ariaLabel: target.getAttribute('aria-label') || null,
      title: target.getAttribute('title') || null,
      indicatorLabels: labels,
      unreadMarkerCount: target.querySelectorAll('[class*="unread" i], [class*="mention" i], [class*="badge" i]').length
    };
  }, expectedRoute.guildId);
}

async function visibleGateLabels(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    return [...document.querySelectorAll('button, a, [role="button"]')]
      .filter(isVisible)
      .map((element) => element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent || '')
      .map((value) => value.replace(/\s+/g, ' ').trim())
      .filter((value) => /^(join server|accept invite|verify|complete setup|select roles?|get started)$/i.test(value))
      .slice(0, 10);
  });
}

async function verifyStage(page, stageName, options = {}) {
  await page.waitForTimeout(options.waitMs ?? 1800);
  const safety = await readDiscordShellSafetyState(page, {
    selector: uiNativeMutationSelector,
    expectedRoute: options.expectExactRoute ? expectedRoute : null
  });
  if (isDiscordLoginUrl(safety.url)) {
    result.stages.push({ name: stageName, url: safety.url });
    throw new Error('Discord session expired: sign-in required; channel mapping was not tested');
  }
  assertDiscordReadOnlyState(safety, {
    guardVersion: 'discord-readonly-ui-native-v1',
    failOnGate: false
  });
  if (safety.hasLoginGate) throw new Error('isolated profile is not authenticated');
  const gateLabels = await visibleGateLabels(page);
  if (gateLabels.length) throw new Error(`visible join/verification gate: ${gateLabels.join(', ')}`);
  if (options.expectExactRoute && !safety.routeIdentity?.matches) {
    throw new Error('expected guild/channel route identity not reached');
  }
  if (options.forumPath && new URL(safety.url).pathname !== options.forumPath) {
    throw new Error('expected forum post route identity not reached');
  }
  if (options.expectExactRoute) {
    const normalizeLabel = (value) => value.toLowerCase()
      .replace(/discord/g, '')
      .replace(/^#/, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    const title = normalizeLabel(safety.title || '');
    const expectedServer = normalizeLabel(serverName);
    const expectedChannel = normalizeLabel(options.channelLabel || channelName);
    if (!expectedServer || !title.includes(expectedServer)) {
      throw new Error(`expected server label not proven in shell title: ${serverName}`);
    }
    if (!expectedChannel || !title.includes(expectedChannel)) {
      const error = new Error(`expected channel label not proven in shell title: ${options.channelLabel || channelName}`);
      error.code = 'CHANNEL_LABEL_UNVERIFIED';
      throw error;
    }
  }
  const lurker = networkBlocks.find(isLurkerRequest);
  if (lurker) throw new Error('members/@me?lurker=true request blocked');
  for (const entry of networkBlocks.filter((candidate) => classifyDiscordBlockedRequest(candidate).classification === 'blocked_expected_ack')) {
    if (!await expectedAckIsRouteBound(page, entry)) {
      throw new Error('read-state acknowledgement could not be bound to the selected guild shell');
    }
  }
  for (const entry of networkBlocks.filter((candidate) => classifyDiscordBlockedRequest(candidate).classification === 'blocked_expected_client_setting')) {
    if (!expectedClientSettingIsNavigationBound(entry)) {
      throw new Error('client-settings attempt did not match expected blocked preference-sync shape');
    }
  }
  const unexpectedBlocked = networkBlocks.find((entry) => {
    const classification = classifyDiscordBlockedRequest(entry).classification;
    return !['telemetry', 'blocked_expected_ack', 'blocked_expected_ack_reset', 'blocked_expected_client_setting'].includes(classification) && !isLurkerRequest(entry);
  });
  if (unexpectedBlocked) throw new Error(`unexpected mutation request blocked: ${unexpectedBlocked.method} ${unexpectedBlocked.url}`);
  if (prohibitedResponses.length) throw new Error('a prohibited mutation request received a response');
  const stage = {
    name: stageName,
    url: safety.url,
    title: safety.title,
    heartbeat: safety.heartbeat,
    activeEditable: safety.activeEditable,
    enabledMutatorCount: safety.enabledMutatorCount,
    routeIdentity: safety.routeIdentity,
    gateLabels,
    blockedRequestCount: networkBlocks.length,
    blockedExpectedAckCount: networkBlocks.filter((entry) => classifyDiscordBlockedRequest(entry).classification === 'blocked_expected_ack').length,
    blockedExpectedClientSettingCount: networkBlocks.filter((entry) => classifyDiscordBlockedRequest(entry).classification === 'blocked_expected_client_setting').length,
    lurkerRequestObserved: false
  };
  result.stages.push(stage);
  return safety;
}

async function readAuthenticatedShellState(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const loginFormVisible = [...document.querySelectorAll('input[type="email"], input[name="email"], form')]
      .some((element) => visible(element) && /log\s*in|email/i.test(`${element.getAttribute('aria-label') || ''} ${element.textContent || ''}`));
    const userAreaVisible = [...document.querySelectorAll('[aria-label], [data-list-id], nav')]
      .some((element) => visible(element) && /user area|private channels|direct messages|guildsnav|servers/i.test(
        `${element.getAttribute('aria-label') || ''} ${element.getAttribute('data-list-id') || ''}`
      ));
    return {
      url: location.href,
      loginFormVisible,
      userAreaVisible,
      authenticatedAccountShell: location.pathname.startsWith('/channels/') && userAreaVisible && !loginFormVisible
    };
  });
}

async function readServerRailState(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const outsideMessages = (element) => !element.closest('main, [role="main"], [aria-label*="Messages" i], [data-message-composer], [role="textbox"]');
    const roots = [...document.querySelectorAll('[data-list-id*="guilds" i], [aria-label*="Servers" i], nav')]
      .filter((element) => visible(element) && outsideMessages(element));
    const items = [...document.querySelectorAll('[data-list-item-id^="guildsnav___"], [role="treeitem"]')]
      .filter((element) => visible(element) && outsideMessages(element));
    const structural = items.map((element) => ({
      id: element.getAttribute('data-list-item-id'),
      ariaExpanded: element.getAttribute('aria-expanded'),
      ariaLabel: element.getAttribute('aria-label'),
      title: element.getAttribute('title'),
      href: element.getAttribute('href') || element.querySelector('a[href]')?.getAttribute('href') || null
    }));
    const guildOrFolderItems = structural.filter((item) =>
      /^guildsnav___(?:\d+|folder)/i.test(item.id || '') || item.ariaExpanded !== null
    );
    return {
      rootCount: roots.length,
      itemCount: structural.length,
      guildOrFolderItemCount: guildOrFolderItems.length,
      items: structural.slice(0, 40)
    };
  });
}

async function waitForServerRailHydration(page, timeoutMs = 10000) {
  const started = Date.now();
  let state = await readServerRailState(page);
  while (Date.now() - started < timeoutMs && state.guildOrFolderItemCount === 0) {
    await page.waitForTimeout(500);
    state = await readServerRailState(page);
  }
  return {
    ...state,
    waitedMs: Date.now() - started,
    hydrated: state.guildOrFolderItemCount > 0
  };
}

async function inspectDiscordEventsSurface(page) {
  return page.evaluate(({ guildId }) => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const outsideMessages = (element) => !element.closest(
      'main, [role="main"], [aria-label*="Messages" i], [data-message-composer], [role="textbox"], [id^="chat-messages-"]'
    );
    const normalize = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const activeGuildShell = location.pathname === `/channels/${guildId}` ||
      location.pathname.startsWith(`/channels/${guildId}/`);
    document.querySelectorAll('[data-discord-readonly-nav-target="events"]').forEach((element) => {
      element.removeAttribute('data-discord-readonly-nav-target');
    });
    const countedSelector = 'nav #channels ul[aria-label="Channels"] > li > div > div[class*="basicChannelRowLink"]';
    const inspected = [...document.querySelectorAll('a[href], button, [role="button"], [role="treeitem"], [data-list-item-id], ' + countedSelector)]
      .filter((element) => visible(element) && outsideMessages(element))
      .map((element) => {
        const text = normalize(element.textContent);
        const ariaLabel = normalize(element.getAttribute('aria-label'));
        const title = normalize(element.getAttribute('title'));
        const href = element.getAttribute('href') || element.querySelector('a[href]')?.getAttribute('href') || null;
        const dataListItemId = element.getAttribute('data-list-item-id');
        const guildOwner = element.closest('[data-list-item-id^="guildsnav___"]');
        const guildOwnerMatch = guildOwner?.getAttribute('data-list-item-id')?.match(/^guildsnav___(\d+)$/);
        const ownerGuildId = guildOwnerMatch?.[1] || null;
        const insideServerRail = Boolean(element.closest('[aria-label*="Servers" i], [data-list-id*="guilds" i]'));
        const label = normalize(`${ariaLabel} ${title} ${text}`);
        const counted = element.matches(countedSelector) && /^\d+ Events?$/i.test(text) &&
          !element.closest('form') && !element.querySelector('a[href], button, input');
        const eventShaped = (element.matches(countedSelector) ? counted : /(^|\s)(server\s+)?events?(\s|$)/i.test(label)) ||
          /guild[-_ ]?events?/i.test(`${dataListItemId || ''} ${href || ''}`);
        const textChannelRoute = Boolean(
          href?.match(new RegExp(`^/channels/${guildId}/\\d+$`)) ||
          /text channel/i.test(ariaLabel)
        );
        let contextText = null;
        let context = element;
        for (let depth = 0; depth < 7 && context; depth += 1, context = context.parentElement) {
          const candidateText = normalize(context.textContent);
          if (candidateText.length >= 20 && candidateText.length <= 2500 &&
              /\b(today|tomorrow|happening|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday|event details)\b/i.test(candidateText)) {
            contextText = candidateText;
            break;
          }
        }
        const guildBound = Boolean(activeGuildShell && eventShaped &&
          (!ownerGuildId || ownerGuildId === guildId) && (
          dataListItemId?.includes(guildId) ||
          href?.startsWith(`/channels/${guildId}`) ||
          element.closest(`[data-list-item-id*="${guildId}"]`) ||
          (!href && ['BUTTON', 'DIV'].includes(element.tagName))
        ));
        return { element, item: {
          tag: element.tagName,
          role: element.getAttribute('role'),
          ariaLabel: ariaLabel || null,
          title: title || null,
          text: text.slice(0, 160) || null,
          href,
          dataListItemId,
          ownerGuildId,
          insideServerRail,
          textChannelRoute,
          contextText,
          guildBound,
          eventShaped,
          label
        } };
      });
    const surfaceCandidates = inspected
      .filter(({ item }) => item.eventShaped && item.guildBound && !item.insideServerRail && !item.textChannelRoute)
      .slice(0, 8);
    const railIndicators = inspected
      .filter(({ item }) => item.eventShaped && item.ownerGuildId === guildId && item.insideServerRail)
      .slice(0, 4);
    if (surfaceCandidates.length === 1) {
      surfaceCandidates[0].element.setAttribute('data-discord-readonly-nav-target', 'events');
    }
    const candidates = surfaceCandidates.map(({ item }) => item);
    const visibleText = candidates.map((item) => item.label).join(' ');
    const countMatch = visibleText.match(/\b(\d{1,3})\s+(?:scheduled\s+)?events?\b/i) ||
      visibleText.match(/\bevents?\s+(\d{1,3})\b/i);
    return {
      checked: true,
      status: candidates.length ? 'visible_not_inspected' : (railIndicators.length ? 'server_rail_indicator_only' : 'not_observed'),
      visible: candidates.length > 0,
      visibleCount: countMatch ? Number.parseInt(countMatch[1], 10) : null,
      candidateCount: candidates.length,
      targetUniquelyProven: candidates.length === 1,
      candidates: candidates.map(({ label, eventShaped, guildBound, ...item }) => item),
      serverRailIndicators: railIndicators.map(({ item: { label, eventShaped, guildBound, ...item } }) => item)
    };
  }, expectedRoute);
}

async function prepareEventsNavigationTarget(page) {
  const locator = page.locator('[data-discord-readonly-nav-target="events"]');
  if (await locator.count() !== 1) throw new Error('Events navigation target is not uniquely proven');
  return locator.evaluate((element) => {
    const label = (element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    const insideMessageArea = Boolean(element.closest(
      '[data-message-composer], [role="textbox"], [id^="chat-messages-"], [aria-label*="Messages" i]'
    ));
    const counted = /^\d+ Events?$/i.test(label) &&
      element.matches('nav #channels ul[aria-label="Channels"] > li > div > div[class*="basicChannelRowLink"]') &&
      !element.querySelector('a[href], button, input');
    const allowedLabel = counted || /^(events|event details|view event)$/i.test(label);
    const allowedElement = counted || element.matches('button, [role="button"], a[href]');
    if (!allowedLabel || !allowedElement || insideMessageArea || element.closest('form')) {
      throw new Error('Events navigation target is not a proven read-only structural control');
    }
    element.removeAttribute('aria-disabled');
    element.removeAttribute('data-discord-readonly-disabled');
    if ('disabled' in element) element.disabled = false;
    element.tabIndex = -1;
    return { label, tag: element.tagName, role: element.getAttribute('role'), href: element.getAttribute('href') };
  });
}

async function extractDiscordEventsWindow(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const normalize = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const directRoots = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="modal" i]')]
      .filter(visible);
    const officialRoots = [...document.querySelectorAll('[role="dialog"]')].filter(visible)
      .filter(element => /^\s*\d+ Events?\s*$/im.test(element.innerText || '') &&
        /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b.+[·•].+\b(?:AM|PM)\b/im.test(element.innerText || ''));
    if (officialRoots.length === 1) {
      return { rendered: true, rootRole: 'dialog', heading: 'Events', text: officialRoots[0].innerText, cards: [] };
    }
    const eventActions = [...document.querySelectorAll('button, [role="button"], a[href]')]
      .filter(visible)
      .filter((element) => /^(interested|going|event details|view event|events)$/i.test(normalize(
        element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent
      )));
    const contextualRoots = eventActions.flatMap((element) => {
      const roots = [];
      let cursor = element.parentElement;
      for (let depth = 0; depth < 8 && cursor; depth += 1, cursor = cursor.parentElement) {
        const text = normalize(cursor.textContent);
        if (text.length >= 20 && text.length <= 8000 &&
            /\b(today|tomorrow|happening|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday|interested|going|event details)\b/i.test(text)) {
          roots.push(cursor);
        }
      }
      return roots;
    });
    const roots = [...new Set([...directRoots, ...contextualRoots])]
      .filter(visible)
      .sort((a, b) => normalize(a.textContent).length - normalize(b.textContent).length);
    const root = roots.find((element) => {
      const text = normalize(element.textContent);
      return text.length <= 2500 &&
        !/\bDirect Messages\b.*\bStores\/Local\b/i.test(text) &&
        /\b(today|tomorrow|happening|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(text) &&
        /\b(interested|going|event details|location|long beach|magic|pauper|commander|edh|draft)\b/i.test(text);
    }) || null;
    if (!root) return { rendered: false, rootRole: null, heading: null, text: null, cards: [] };
    const heading = [...root.querySelectorAll('h1, h2, h3, [role="heading"]')]
      .filter(visible)
      .map((element) => normalize(element.textContent))
      .find(Boolean) || null;
    const cardCandidates = [...root.querySelectorAll('[role="listitem"], article, li, [class*="event" i]')]
      .filter(visible)
      .map((element) => normalize(element.textContent))
      .filter((value) => value.length >= 8 && value.length <= 1600)
      .filter((value) => /\b(today|tomorrow|happening|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jul|aug|sep|oct|nov|dec|event)\b/i.test(value));
    const cards = [...new Set(cardCandidates)]
      .filter((value, index, values) => !values.some((other, otherIndex) => otherIndex !== index && other.length < value.length && value.includes(other)))
      .slice(0, 12);
    return {
      rendered: true,
      rootRole: root.getAttribute('role') || root.tagName,
      heading,
      text: normalize(root.textContent).slice(0, 8000),
      cards
    };
  });
}

async function captureServerRailScreenshot(page) {
  const safeName = `server-rail-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
  const screenshotPath = path.join(screenshotDir, safeName);
  // This narrow clip contains only the server rail, excluding DMs/messages.
  await page.screenshot({ path: screenshotPath, clip: { x: 0, y: 0, width: 96, height: result.viewport.height } });
  return screenshotPath;
}

async function markAndInspectNavigation(page) {
  return page.evaluate(({ guildId, channelId, serverName }) => {
    const isVisible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const outsideMessages = (element) => !element.closest('main, [role="main"], [aria-label*="Messages" i], [data-message-composer], [role="textbox"]');
    const exactGuildPrefix = `/channels/${guildId}`;
    const exactChannelPath = `/channels/${guildId}/${channelId}`;
    const anchors = [...document.querySelectorAll('a[href]')].filter(outsideMessages);
    const guildAnchors = anchors.filter((anchor) => {
      const href = anchor.getAttribute('href') || '';
      return href === exactGuildPrefix || href.startsWith(`${exactGuildPrefix}/`);
    });
    const guildTreeitems = [...document.querySelectorAll(`[role="treeitem"][data-list-item-id="guildsnav___${guildId}"]`)]
      .filter(outsideMessages);
    const channelAnchors = anchors.filter((anchor) => anchor.getAttribute('href') === exactChannelPath);
    const visibleGuildChannels = anchors
      .filter((anchor) => {
        const href = anchor.getAttribute('href') || '';
        return isVisible(anchor) && new RegExp(`^/channels/${guildId}/\\d+$`).test(href);
      })
      .slice(0, 50)
      .map((anchor) => {
        const label = (
          anchor.getAttribute('aria-label') ||
          anchor.getAttribute('title') ||
          anchor.textContent ||
          ''
        ).replace(/\s+/g, ' ').trim();
        const row = anchor.closest('[role="treeitem"], li') || anchor;
        const visibleName = anchor.querySelector('[class^="name_"], [class*=" name_"], [class^="channelName_"]')?.textContent?.trim();
        const marker = [
          anchor.getAttribute('data-list-item-id'), row.getAttribute('data-list-item-id'),
          anchor.getAttribute('class'), row.getAttribute('class')
        ].filter(Boolean).join(' ');
        const thread = Boolean(anchor.closest('[class*="activeThreads" i], [aria-label="Active Threads" i]')) ||
          /(?:^|[,(:]\s*)(?:active\s+)?thread(?:$|[),])/i.test(anchor.getAttribute('aria-label') || '') ||
          /(?:^|[\s_-])(?:thread|threadLink|threadContainer)(?:[\s_-]|$)/i.test(marker);
        const notText = /\b(?:voice|stage|forum|media) channel\b/i.test(label);
        return {
          href: anchor.getAttribute('href'),
          label: (visibleName || label).replace(/^#\s*/, '').replace(/(?:\s+|[,(:]\s*)text channel\b.*$/i, '')
            .replace(/\s*[,(:]\s*(?:active\s+)?thread(?:$|[),].*$)/i, '')
            .replace(/,?\s+(?:unread|\d+ mentions?)\b.*$/i, '').trim(),
          kind: thread ? 'thread' : !notText && (/\btext channel\b/i.test(label) || /^#/.test(label)) ? 'channel' : null,
          active: Boolean(row.querySelector('[class*="unread" i], [class*="mention" i]')) ||
            /\b(?:unread|mention|active thread)\b/i.test(label)
        };
      });
    const folderControls = [...document.querySelectorAll('button, [role="button"], [role="treeitem"][aria-expanded]')].filter((element) => {
      if (!outsideMessages(element)) return false;
      const label = `${element.getAttribute('aria-label') || ''} ${element.getAttribute('title') || ''}`.trim();
      const hasFolderShape = element.hasAttribute('aria-expanded') || /folder/i.test(label) || Boolean(element.querySelector('[class*="folder" i]'));
      if (!hasFolderShape) return false;
      if (!serverName) return false;
      const normalized = serverName.toLowerCase().replace(/discord/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
      const tokens = normalized.split(' ').filter((token) => token.length >= 4);
      const descendantLabels = [...element.querySelectorAll('[aria-label], [title], img[alt]')]
        .map((child) => `${child.getAttribute('aria-label') || ''} ${child.getAttribute('title') || ''} ${child.getAttribute('alt') || ''}`)
        .join(' ');
      const haystack = `${label} ${element.textContent || ''} ${descendantLabels}`.toLowerCase();
      return tokens.length > 0 && tokens.some((token) => haystack.includes(token));
    });
    const guildNavigationRoot = document.querySelector('[aria-label*="Servers" i], [data-list-id*="guilds" i]');
    const structuralCandidates = guildNavigationRoot
      ? [...guildNavigationRoot.querySelectorAll('a[href], button, [role="button"], [role="treeitem"]')]
        .filter(outsideMessages)
        .slice(0, 40)
        .map((element) => ({
          tag: element.tagName,
          role: element.getAttribute('role'),
          href: element.getAttribute('href'),
          ariaLabel: element.getAttribute('aria-label'),
          title: element.getAttribute('title'),
          dataListItemId: element.getAttribute('data-list-item-id'),
          ariaExpanded: element.getAttribute('aria-expanded'),
          visible: isVisible(element),
          descendantLabels: [...element.querySelectorAll('[aria-label], [title], img[alt]')]
            .map((child) => `${child.getAttribute('aria-label') || ''} ${child.getAttribute('title') || ''} ${child.getAttribute('alt') || ''}`.replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .slice(0, 12)
        }))
      : [];

    document.querySelectorAll('[data-discord-readonly-nav-target]').forEach((element) => element.removeAttribute('data-discord-readonly-nav-target'));
    const visibleGuildAnchors = [...new Set([...guildAnchors, ...guildTreeitems])].filter(isVisible);
    const visibleChannelAnchors = channelAnchors.filter(isVisible);
    if (visibleGuildAnchors.length === 1) visibleGuildAnchors[0].setAttribute('data-discord-readonly-nav-target', 'guild');
    if (visibleChannelAnchors.length === 1) visibleChannelAnchors[0].setAttribute('data-discord-readonly-nav-target', 'channel');

    let folderControl = null;
    if (visibleGuildAnchors.length === 0 && guildAnchors.length === 1) {
      let cursor = guildAnchors[0].parentElement;
      while (cursor && !folderControl) {
        const candidate = cursor.matches('button, [role="button"]') ? cursor : cursor.querySelector(':scope > button, :scope > [role="button"]');
        if (candidate && outsideMessages(candidate)) folderControl = candidate;
        cursor = cursor.parentElement;
      }
    }
    if (!folderControl && folderControls.length === 1) folderControl = folderControls[0];
    if (folderControl) folderControl.setAttribute('data-discord-readonly-nav-target', 'folder');

    return {
      guildAnchorCount: guildAnchors.length,
      visibleGuildAnchorCount: visibleGuildAnchors.length,
      channelAnchorCount: channelAnchors.length,
      visibleChannelAnchorCount: visibleChannelAnchors.length,
      relevantFolderControlCount: folderControls.length,
      folderControlProven: Boolean(folderControl),
      folderControlLabel: folderControl ? (folderControl.getAttribute('aria-label') || folderControl.getAttribute('title') || '').trim() : null,
      guildNavigationRootFound: Boolean(guildNavigationRoot),
      visibleGuildChannels,
      structuralCandidates
    };
  }, { ...expectedRoute, serverName });
}

async function controlledNavigationClick(page, target, expectedHref = null, requireSafePoint = false) {
  const selector = `[data-discord-readonly-nav-target="${target}"]`;
  const locator = page.locator(selector);
  if (await locator.count() !== 1) throw new Error(`${target} navigation target is not uniquely proven`);
  const proof = await locator.evaluate((element) => ({
    tag: element.tagName,
    href: element.getAttribute('href'),
    dataListItemId: element.getAttribute('data-list-item-id'),
    ariaLabel: element.getAttribute('aria-label'),
    title: element.getAttribute('title'),
    insideMessageArea: Boolean(element.closest('main, [role="main"], [aria-label*="Messages" i], [data-message-composer], [role="textbox"]')),
    disabled: 'disabled' in element ? element.disabled : element.getAttribute('aria-disabled') === 'true'
  }));
  if (proof.insideMessageArea) throw new Error(`${target} target is inside message/composer area`);
  if (proof.disabled) throw new Error(`${target} navigation target is disabled`);
  const expectedGuildTreeitem = target === 'guild' &&
    proof.dataListItemId === `guildsnav___${expectedRoute.guildId}`;
  if (expectedHref && !expectedGuildTreeitem && proof.href !== expectedHref && !proof.href?.startsWith(`${expectedHref}/`)) {
    throw new Error(`${target} href does not match mapped identity`);
  }
  let position;
  if (target === 'channel') {
    await locator.scrollIntoViewIfNeeded({ timeout: 5000 });
    position = await locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const xFractions = [0.5, 0.12, 0.88, 0.03, 0.97];
      for (const yf of [0.5, 0.2, 0.8]) {
        for (const xf of xFractions) {
          const x = Math.floor(rect.width * xf);
          const y = Math.floor(rect.height * yf);
          const hit = document.elementFromPoint(rect.left + x, rect.top + y);
          if (hit === element || (element.contains(hit) && hit.closest('a[href]') === element &&
              !hit.closest('button, [role="button"], input, [contenteditable="true"]'))) return { x, y };
        }
      }
      return undefined;
    });
    if (requireSafePoint && !position) throw new Error('no proven non-interactive channel link click point');
  }
  try {
    await locator.click({ position, timeout: 8000 });
  } catch (error) {
    if (target === 'channel' && error.name === 'TimeoutError' && /intercepts pointer events/.test(error.message)) {
      throw new Error('mapped channel click intercepted by Discord overlay');
    }
    throw error;
  }
  return proof;
}

async function probeFolderTooltips(page) {
  const folders = page.locator('[aria-label*="Servers" i] [role="treeitem"][aria-expanded], [data-list-id*="guilds" i] [role="treeitem"][aria-expanded]');
  const count = await folders.count();
  if (count < 1 || count > 12) throw new Error(`unexpected folder-control count: ${count}`);
  const expectedTooltip = folderName.trim().toLowerCase();
  const normalized = serverName.toLowerCase().replace(/discord/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const tokens = normalized.split(' ').filter((token) => token.length >= 4);
  const probes = [];
  const matches = [];
  for (let index = 0; index < count; index += 1) {
    const folder = folders.nth(index);
    const structural = await folder.evaluate((element) => ({
      id: element.getAttribute('data-list-item-id'),
      insideMessageArea: Boolean(element.closest('main, [role="main"], [aria-label*="Messages" i], [data-message-composer], [role="textbox"]')),
      expanded: element.getAttribute('aria-expanded')
    }));
    if (!structural.id || structural.insideMessageArea) throw new Error('folder hover target is not a stable server-navigation treeitem');
    await folder.hover();
    await page.waitForTimeout(500);
    const tooltips = await page.locator('[role="tooltip"]').evaluateAll((elements) => elements
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      })
      .map((element) => (element.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean));
    const tooltip = tooltips.at(-1) || null;
    const matched = Boolean(tooltip && (
      (expectedTooltip && tooltip.toLowerCase() === expectedTooltip) ||
      (!expectedTooltip && tokens.some((token) => tooltip.toLowerCase().includes(token)))
    ));
    probes.push({ ...structural, tooltip, matched });
    if (matched) matches.push({ index, id: structural.id, tooltip });
    await verifyStage(page, `folder_hover_${index + 1}`, { waitMs: 50 });
  }
  if (matches.length === 1) {
    await folders.nth(matches[0].index).evaluate((element) => element.setAttribute('data-discord-readonly-nav-target', 'folder'));
  }
  return { count, probes, matches, uniqueMatch: matches.length === 1 };
}

async function classifyTinyWindow(page, channelId = null) {
  const messages = await extractDiscordVisibleMessages(page, {
    limit: maxVisibleMessages,
    maxCharactersPerMessage: 1200,
    channelId
  });
  const patterns = [
    ['user_involvement', /\bmetavirus\b/],
    ['direct_question_or_request', /(?:\?|(?:\b(?:what do you think|do you like|have you|can you|could you|would you|are you|did you)\b))/],
    ['event', /\b(event|commander|draft|prerelease|sealed|fnm|tournament)\b/],
    ['cancellation_or_change', /\b(cancel|closed|closure|reschedul|changed?|tonight)\b/],
    ['fit_or_power', /\b(proxy|proxies|cedh|bracket|power level|casual|competitive)\b/],
    ['community_or_lfg', /\b(lfg|looking for|anyone want|anyone down|anyone free|meet ?up|meet together|get together|want to play|play at|pod|turnout|new player|beginner)\b/]
  ];
  const findingCandidates = messages.flatMap((message) => {
    const text = message.text.toLowerCase();
    const categories = patterns.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
    if (!categories.length) return [];
    return [{
      messageId: message.messageId || null,
      timestamp: message.timestamp || null,
      categories,
      text: message.text.slice(0, 500)
    }];
  }).slice(0, 3);
  const categories = [...new Set(findingCandidates.flatMap((candidate) => candidate.categories))];
  const timestamps = messages.map((message) => message.timestamp).filter(Boolean);
  return {
    messages,
    messageCount: messages.length,
    firstSeenMessageId: messages[0]?.messageId || null,
    lastSeenMessageId: messages.at(-1)?.messageId || null,
    firstSeenMessageAt: timestamps[0] || null,
    lastSeenMessageAt: timestamps.at(-1) || null,
    usefulFindingPresent: categories.length > 0,
    usefulCategories: categories,
    findingCandidates
  };
}

async function scrollMessageViewport(page, channelId = null, anchorId = null, toTail = false) {
  return page.evaluate(({channelId,anchorId,toTail}) => {
    const firstMessage = [...document.querySelectorAll('[id^="chat-messages-"], [role="article"]')]
      .find((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && (!channelId ||
          element.id.startsWith('chat-messages-'+channelId+'-') ||
          (element.getAttribute('data-list-item-id') || '').startsWith('chat-messages___'+channelId+'-'));
      });
    if (!firstMessage) return { moved: false, reason: 'no_visible_message' };

    let scroller = firstMessage.parentElement;
    while (scroller && scroller !== document.body) {
      const style = getComputedStyle(scroller);
      if (scroller.scrollHeight > scroller.clientHeight + 40 &&
          /(auto|scroll)/i.test(style.overflowY || '')) break;
      scroller = scroller.parentElement;
    }
    if (!scroller || scroller === document.body) return { moved: false, reason: 'no_message_scroller' };

    const before = scroller.scrollTop;
    // Use the oldest sampled message as an anchor: move it near the bottom
    // without scrolling it out, so the next extraction can overlap that ID
    // and still pick up the maximum available older messages.
    const anchor = /^\d{15,22}$/.test(anchorId || '') && [...scroller.querySelectorAll('[id^="chat-messages-"], [data-list-item-id^="chat-messages___"]')]
      .find(element => (element.id || element.getAttribute('data-list-item-id') || '').endsWith('-'+anchorId) ||
        element.id === 'chat-messages-'+anchorId);
    const bottom = Math.min(innerHeight,scroller.getBoundingClientRect().bottom);
    const step = anchor ? bottom-anchor.getBoundingClientRect().top-36 : scroller.clientHeight * 0.2;
    const target = toTail ? scroller.scrollHeight-scroller.clientHeight :
      Math.max(0, before - Math.min(scroller.clientHeight-12,Math.max(24, Math.floor(step))));
    scroller.scrollTop = target;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    return { moved: target !== before, before, after: target };
  },{channelId,anchorId,toTail});
}

async function classifyBoundedWindows(page, channelLabel, cursor = null, forum = null) {
  const windows = [];
  const messagesByKey = new Map();
  const proof = newHistoryProof(cursor);
  let stopReason = 'existing_window_budget_exhausted';

  if (cursor || forum) {
    const positioned = await scrollMessageViewport(page,forum?.id,null,true);
    if (positioned.moved) {
      await page.waitForTimeout(700);
      await verifyStage(page,'history_tail_verified',
        {expectExactRoute:!forum,forumPath:forum?.path,channelLabel,waitMs:0});
    }
  }
  for (let index = 0; index < maxReadWindows || (cursor && canCatchUp()); index += 1) {
    const current = await classifyTinyWindow(page,forum?.id);
    proof.observe(current.messages);
    windows.push({
      index: index + 1,
      messageCount: current.messageCount,
      firstSeenMessageId: current.firstSeenMessageId,
      lastSeenMessageId: current.lastSeenMessageId,
      firstSeenMessageAt: current.firstSeenMessageAt,
      lastSeenMessageAt: current.lastSeenMessageAt
    });
    for (const message of current.messages) {
      const key = message.messageId || `${message.timestamp || ''}:${message.text}`;
      messagesByKey.set(key, message);
    }
    if (proof.reached || (index + 1 >= maxReadWindows && !(cursor && canCatchUp()))) {
      if (cursor && !proof.reached && routeTimeoutMs) stopReason = 'existing_route_deadline_reached';
      break;
    }

    const movement = await scrollMessageViewport(page,forum?.id,current.firstSeenMessageId);
    windows.at(-1).historyMovement = movement;
    if (!movement.moved) {
      stopReason = movement.reason || 'history_did_not_scroll';
      break;
    }
    result.readOnlyHistoryTraversalUsed = true;
    await page.waitForTimeout(900);
    await verifyStage(page, `bounded_history_window_${index + 2}`,
      { expectExactRoute: !forum, forumPath:forum?.path, channelLabel, waitMs: 50 });
  }

  const messages = [...messagesByKey.values()].sort((a, b) =>
    String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
  const patterns = [
    ['user_involvement', /\bmetavirus\b/i],
    ['direct_question_or_request', /(?:\?|(?:\b(?:what do you think|do you like|have you|can you|could you|would you|are you|did you)\b))/i],
    ['event', /\b(event|commander|draft|prerelease|sealed|fnm|tournament)\b/i],
    ['cancellation_or_change', /\b(cancel|closed|closure|reschedul|changed?|tonight)\b/i],
    ['fit_or_power', /\b(proxy|proxies|cedh|bracket|power level|casual|competitive)\b/i],
    ['community_or_lfg', /\b(lfg|looking for|anyone want|anyone down|anyone free|meet ?up|meet together|get together|want to play|play at|pod|turnout|new player|beginner)\b/i]
  ];
  const findingCandidates = messages.flatMap((message) => {
    const categories = patterns.filter(([, pattern]) => pattern.test(message.text)).map(([name]) => name);
    if (!categories.length) return [];
    return [{
      messageId: message.messageId || null,
      timestamp: message.timestamp || null,
      categories,
      text: message.text.slice(0, 500)
    }];
  });
  const categories = [...new Set(findingCandidates.flatMap((candidate) => candidate.categories))];
  const timestamps = messages.map((message) => message.timestamp).filter(Boolean);
  return {
    windows,
    observedDiagnosticMatches: countDiscordDiagnosticMatches(messages, diagnosticTerm),
    messageCount: messages.length,
    firstSeenMessageId: messages[0]?.messageId || null,
    lastSeenMessageId: messages.at(-1)?.messageId || null,
    firstSeenMessageAt: timestamps[0] || null,
    lastSeenMessageAt: timestamps.at(-1) || null,
    usefulFindingPresent: categories.length > 0,
    usefulCategories: categories,
    findingCandidates,
    interpretationEvidence: messages.filter(message => message.modelExcerpt)
      .map(({messageId,timestamp,modelExcerpt}) => ({messageId,timestamp,modelExcerpt})),
    history:proof.result(stopReason)
  };
}

async function mountedForumCards(page) {
  return page.locator('li[data-item-role="item"] > div[data-item-id][class*="mainCard"]').evaluateAll(elements =>
    elements.flatMap(element => {
      const rect = element.getBoundingClientRect();
      const id = element.getAttribute('data-item-id');
      const title = element.querySelector('h3[class*="postTitleText"]')?.textContent?.trim();
      return title && /^\d{15,22}$/.test(id || '') && rect.width > 0 && rect.height > 0
        ? [{id,title}] : [];
    }));
}

async function readForumPosts(page, cards) {
  const parentId = expectedRoute.channelId;
  const prefix = `/channels/${expectedRoute.guildId}/`;
  const parentPath = prefix+parentId;
  result.provenForumChannelIds = [parentId];
  result.forum = {visible:cards.length, read:0, gaps:[], cursors:{}, posts:[]};
  try {
    for (const post of cards) {
      if (routeTimeoutMs && !canCatchUp()) {
        for (const remaining of cards.slice(cards.indexOf(post))) {
          result.forum.gaps.push({id:remaining.id,reason:'existing_route_deadline_reached'});
        }
        break;
      }
      if (new URL(page.url()).pathname !== parentPath) {
        expectedRoute.channelId = parentId;
        const nav = await markAndInspectNavigation(page);
        if (nav.visibleChannelAnchorCount !== 1) throw new Error('forum parent route no longer uniquely visible');
        requestStage = 'forum_navigation';
        await controlledNavigationClick(page,'channel',parentPath,true);
        await verifyStage(page,'forum_parent_verified',{expectExactRoute:true,waitMs:900});
      }
      await verifyStage(page,'forum_before_post',{expectExactRoute:true,waitMs:0});
      const target = page.locator(`li[data-item-role="item"] > div[class*="mainCard"][data-item-id="${post.id}"] h3[class*="postTitleText"]`);
      if (await target.count() !== 1 || !await target.isVisible() || (await target.textContent()).trim() !== post.title) {
        result.forum.gaps.push({id:post.id,reason:'forum_card_not_unique'});
        continue;
      }
      if (!await target.evaluate(el => !el.closest('button,a,form,[contenteditable="true"],[role="textbox"]'))) {
        result.forum.gaps.push({id:post.id,reason:'forum_card_control_not_proven'});
        continue;
      }
      // No menu, link text, composer, reaction, or forum creation control is
      // touched. The card's stable thread ID must match the actual destination.
      requestStage = 'forum_navigation';
      result.provenForumChannelIds.push(post.id);
      try {
        await target.scrollIntoViewIfNeeded({timeout:5000});
        await target.click({timeout:5000});
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        await verifyStage(page,'forum_click_timeout_verified',{waitMs:0});
        result.forum.gaps.push({id:post.id,reason:'forum_card_navigation_timed_out'});
        continue;
      }
      const forumPath = parentPath+'/threads/'+post.id;
      const destination = {id:post.id,path:forumPath};
      try {
        await verifyStage(page,'forum_post_verified',{forumPath,waitMs:1600});
      } catch (error) {
        if (error.message !== 'expected forum post route identity not reached') throw error;
        await verifyStage(page,'forum_post_identity_failed',{waitMs:0});
        result.forum.gaps.push({id:post.id,reason:'forum_destination_not_verified'});
        break;
      }
      const content = await classifyBoundedWindows(page,post.title,savedForumCursors[post.id] || null,destination);
      await verifyStage(page,'forum_post_read_verified',{forumPath,waitMs:0});
      if (!content.messageCount || !content.history.complete) {
        result.forum.gaps.push({id:post.id,reason:content.history.reason || 'forum_post_has_no_verified_messages'});
      } else if (content.lastSeenMessageId) {
        result.forum.cursors[post.id] = content.lastSeenMessageId;
      }
      result.forum.posts.push({href:prefix+post.id,kind:'thread',messageCount:content.messageCount,
        findingCandidates:content.findingCandidates,observedDiagnosticMatches:content.observedDiagnosticMatches});
      result.forum.read++;
      requestStage = 'forum_navigation';
    }
  } finally {
    expectedRoute.channelId = parentId;
  }
}

async function sampleVisibleDiscovery(page) {
  const known = new Set(discovery.knownPaths);
  const seen = new Set(discovery.seenPaths);
  const original = expectedRoute.channelId;
  async function inspectCurrentChannel() {
    const before = await markAndInspectNavigation(page);
    if (before.visibleChannelAnchorCount !== 1) return before;
    // Discord exposes active threads on sidebar hover. Never use the
    // adjacent create/invite controls or click "Join Thread".
    const anchor = page.locator('[data-discord-readonly-nav-target="channel"]');
    try {
      await anchor.hover({ timeout: 1500 });
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      return before;
    }
    await page.waitForTimeout(420);
    await verifyStage(page, 'discovery_sidebar_hover_verified', { waitMs: 0 });
    return markAndInspectNavigation(page);
  }
  const inventory = await inspectCurrentChannel();
  const visible = chooseDiscordDiscoveryRoutes(inventory.visibleGuildChannels, {
    guildId: expectedRoute.guildId, known, seen: new Set(), channelLimit: 50, threadLimit: 50
  });
  const selection = chooseDiscordDiscoveryRoutes(inventory.visibleGuildChannels, {
    guildId: expectedRoute.guildId, known, seen,
    channelLimit: discovery.channelLimit, threadLimit: 1
  });
  result.discovery = {
    visibleRouteCount: inventory.visibleGuildChannels.length,
    visibleChannels: visible.channels.map((row) => row.href),
    visibleThreads: visible.threads.map((row) => row.href),
    reads: [],
    unverifiedRoutes: 0
  };
  const budget = [...selection.threads, ...selection.channels];
  try {
    for (const route of budget) {
      const current = await markAndInspectNavigation(page);
      if (!chooseDiscordDiscoveryRoutes(current.visibleGuildChannels, {
        guildId: expectedRoute.guildId, known, seen, channelLimit: 50, threadLimit: 50
      })[route.kind === 'thread' ? 'threads' : 'channels'].some((item) => item.href === route.href)) continue;
      await verifyStage(page, 'discovery_before_navigation', { waitMs: 0 });
      expectedRoute.channelId = route.href.split('/').at(-1);
      const proof = await markAndInspectNavigation(page);
      if (proof.visibleChannelAnchorCount !== 1) {
        expectedRoute.channelId = new URL(page.url()).pathname.split('/').at(-1);
        continue;
      }
      requestStage = 'channel_selection';
      await controlledNavigationClick(page, 'channel', route.href, true);
      requestStage = 'message_rendering';
      try {
        await verifyStage(page, 'discovery_destination_verified', {
          expectExactRoute: true, channelLabel: route.label, waitMs: 2200
        });
      } catch (error) {
        if (error.code !== 'CHANNEL_LABEL_UNVERIFIED') throw error;
        // No discovery messages were read. Still enforce the full state and
        // mutation guard, then keep the independently verified mapped result.
        await verifyStage(page, 'discovery_destination_skipped', { waitMs: 0 });
        result.discovery.unverifiedRoutes += 1;
        break;
      }
      const observed = await classifyBoundedWindows(page, route.label);
      await verifyStage(page, 'discovery_read_verified', {
        expectExactRoute: true, channelLabel: route.label, waitMs: 50
      });
      result.discovery.reads.push({
        href: route.href, kind: route.kind, messageCount: observed.messageCount,
        findingCandidates: observed.findingCandidates,
        observedDiagnosticMatches: observed.observedDiagnosticMatches
      });
      seen.add(route.href);
      // One more explicit thread may appear when a new channel is opened.
      if (route.kind === 'channel' && !budget.some((item) => item.kind === 'thread')) {
        const next = await inspectCurrentChannel();
        const threads = chooseDiscordDiscoveryRoutes(next.visibleGuildChannels, {
          guildId: expectedRoute.guildId, known, seen, channelLimit: 0, threadLimit: 50
        }).threads;
        result.discovery.visibleThreads.push(...threads.map((item) => item.href));
        budget.push(...threads.slice(0, 1));
      }
    }
  } finally {
    expectedRoute.channelId = original;
  }
}

let page = null;
try {
  page = await context.newPage();
  requestStage = 'home_load';
  await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await verifyStage(page, 'discord_home_loaded');
  result.authenticatedShell = await readAuthenticatedShellState(page);
  if (!result.authenticatedShell.authenticatedAccountShell) {
    throw new Error(isDiscordLoginUrl(result.authenticatedShell.url)
      ? 'Discord session expired: sign-in required; channel mapping was not tested'
      : 'authenticated Discord account shell was not proven');
  }
  requestStage = 'server_rail_hydration';
  result.serverRailHydration = await waitForServerRailHydration(page);
  result.serverRailScreenshot = await captureServerRailScreenshot(page);
  if (!result.serverRailHydration.hydrated) {
    throw new Error('server_rail_not_detected after bounded shell hydration');
  }

  let navigation = await markAndInspectNavigation(page);
  result.stages.at(-1).navigation = navigation;

  // An already visible exact guild target needs no folder interaction. Hovering
  // unrelated folders can open popovers that intercept the navigation rail.
  if (navigation.visibleGuildAnchorCount !== 1 && folderName.trim()) {
    const hoverProof = await probeFolderTooltips(page);
    result.folderTooltipProbes = hoverProof;
    if (!hoverProof.uniqueMatch) {
      throw new Error('folder tooltips do not uniquely prove the mapped folder');
    }
    navigation = {
      ...navigation,
      folderControlProven: true,
      folderControlLabel: hoverProof.matches[0].tooltip
    };
  }

  if (navigation.visibleGuildAnchorCount !== 1) {
    if (!navigation.folderControlProven) {
      const hoverProof = await probeFolderTooltips(page);
      result.folderTooltipProbes = hoverProof;
      if (!hoverProof.uniqueMatch) throw new Error('mapped guild is not visible and folder tooltips do not uniquely prove its folder');
      navigation = { ...navigation, folderControlProven: true, folderControlLabel: hoverProof.matches[0].tooltip };
    }
    result.folderExpansionRequired = true;
    result.stages.push({ name: 'folder_navigation_proof', navigation });
    requestStage = 'folder_navigation';
    await controlledNavigationClick(page, 'folder');
    await verifyStage(page, 'folder_expanded');
    navigation = await markAndInspectNavigation(page);
    result.stages.at(-1).navigation = navigation;
  }

  if (navigation.visibleGuildAnchorCount !== 1) throw new Error('mapped guild anchor is not uniquely visible after folder handling');
  result.guildIndicatorBefore = await readGuildIndicator(page);
  if (!result.guildIndicatorBefore.observable) throw new Error('target guild unread/mention state is not observable before navigation');
  requestStage = 'server_selection';
  await controlledNavigationClick(page, 'guild', `/channels/${expectedRoute.guildId}`);
  const guildShell = await verifyStage(page, 'guild_selected');
  const landing = new URL(guildShell.url).pathname.match(/^\/channels\/(\d+)\/(\d+)(?:\/|$)/);
  if (landing?.[1] === expectedRoute.guildId) result.guildLandingChannelId = landing[2];
  // Move off the guild rail without clicking so hover-triggered server
  // popovers cannot intercept the subsequent exact-channel click.
  await page.mouse.move(0, 0);

  navigation = await markAndInspectNavigation(page);
  result.stages.at(-1).navigation = navigation;
  if (navigation.visibleChannelAnchorCount === 0) {
    // The guild URL can resolve before Discord renders its channel sidebar.
    // Wait only for the exact mapped link, then rerun the guard and uniqueness proof.
    try {
      await page.locator(`a[href="/channels/${expectedRoute.guildId}/${expectedRoute.channelId}"]`).first()
        .waitFor({ state: 'visible', timeout: 6500 });
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
    }
    await verifyStage(page, 'guild_channel_sidebar_checked', { waitMs: 0 });
    navigation = await markAndInspectNavigation(page);
    result.stages.at(-1).navigation = navigation;
  }
  result.discordEventsSurface = await inspectDiscordEventsSurface(page);
  if (mode === 'events') {
    if (!result.discordEventsSurface.visible || !result.discordEventsSurface.targetUniquelyProven) {
      throw new Error(`Discord Events surface is not uniquely reachable: ${result.discordEventsSurface.status}`);
    }
    result.discordEventsSurface.navigationProof = await prepareEventsNavigationTarget(page);
    requestStage = 'events_surface_navigation';
    await controlledNavigationClick(page, 'events');
    await verifyStage(page, 'events_surface_opened', { waitMs: 2200 });
    requestStage = 'events_surface_read';
    result.discordEventsWindow = await extractDiscordEventsWindow(page);
    const summaryText = result.discordEventsSurface.candidates[0]?.contextText || null;
    if (!result.discordEventsWindow.rendered && !summaryText) {
      throw new Error('Discord Events surface did not expose a readable bounded summary or detail root');
    }
    await verifyStage(page, 'events_surface_read_verified', { waitMs: 100 });
    result.status = result.discordEventsWindow.rendered
      ? 'events_surface_detail_read_succeeded_safely'
      : 'events_surface_summary_read_succeeded_safely';
    result.routeState = result.discordEventsWindow.rendered
      ? 'ui_native_events_detail_read_verified'
      : 'ui_native_events_summary_read_verified';
    result.latestRunResult = result.discordEventsWindow.rendered
      ? 'events_surface_detail_read_verified'
      : 'events_surface_summary_read_verified';
  } else {
  if (navigation.visibleChannelAnchorCount !== 1) throw new Error('mapped channel anchor is not uniquely visible after guild selection');
  requestStage = 'channel_selection';
  await controlledNavigationClick(page, 'channel', `/channels/${expectedRoute.guildId}/${expectedRoute.channelId}`);
  await verifyStage(page, 'channel_selected', { expectExactRoute: true, waitMs: 2500 });

  if (mode === 'content') {
    requestStage = 'message_rendering';
    const forumCards = await mountedForumCards(page);
    if (forumCards.length) {
      await readForumPosts(page,forumCards);
      result.messageContentInspected = result.forum.read > 0;
      result.history = {complete:result.forum.gaps.length === 0, reason:result.forum.gaps[0]?.reason || null};
      result.messageWindow = {messageCount:result.forum.posts.reduce((sum,p) => sum+p.messageCount,0)};
      result.status = 'content_read_succeeded_safely';
      result.routeState = 'ui_native_read_verified';
      result.latestRunResult = result.forum.read ? 'forum_posts_read' : 'forum_posts_unverified';
    } else {
    const windowResult = await classifyBoundedWindows(page, undefined, savedMessageId);
    await verifyStage(page, 'bounded_content_read_verified', { expectExactRoute: true, waitMs: 100 });
    result.messageContentInspected = true;
    result.contentWindows = windowResult.windows;
    result.history = windowResult.history;
    result.messageWindow = {
      messageCount: windowResult.messageCount,
      firstSeenMessageId: windowResult.firstSeenMessageId,
      lastSeenMessageId: windowResult.lastSeenMessageId,
      firstSeenMessageAt: windowResult.firstSeenMessageAt,
      lastSeenMessageAt: windowResult.lastSeenMessageAt
    };
    result.usefulFindingPresent = windowResult.usefulFindingPresent;
    result.usefulCategories = windowResult.usefulCategories;
    result.findingCandidates = windowResult.findingCandidates;
    result.interpretationEvidence = windowResult.interpretationEvidence;
    result.observedDiagnosticMatches = windowResult.observedDiagnosticMatches;
    result.status = 'content_read_succeeded_safely';
    result.routeState = 'ui_native_read_verified';
    result.latestRunResult = networkBlocks.some((entry) => classifyDiscordBlockedRequest(entry).classification === 'blocked_expected_client_setting')
      ? 'read_verified_with_blocked_client_state'
      : (windowResult.usefulFindingPresent ? 'useful_finding' : 'quiet');
    if (discovery) await sampleVisibleDiscovery(page);
    }
  } else {
    result.status = 'shell_reached_safely';
    result.routeState = 'ui_native_shell_only';
    result.latestRunResult = networkBlocks.some((entry) => classifyDiscordBlockedRequest(entry).classification === 'blocked_expected_client_setting')
      ? 'shell_verified_with_blocked_client_state'
      : 'success';
  }
  }
  result.guildIndicatorAfter = await readGuildIndicator(page);
  result.guildIndicatorUnchanged = JSON.stringify(result.guildIndicatorBefore) === JSON.stringify(result.guildIndicatorAfter);
  if (!result.guildIndicatorUnchanged) throw new Error('target guild unread/mention state changed during guarded read');
} catch (error) {
  result.status = 'failed_closed';
  result.routeState = 'blocked_for_this_run';
  result.failureStage = result.stages.at(-1)?.name || 'before_home_preflight';
  result.failureReason = error.message;
  const blockedClassifications = networkBlocks.map((entry) => classifyDiscordBlockedRequest(entry).classification);
  const hasUnknownOrProhibited = networkBlocks.some((entry) =>
    classifyDiscordBlockedRequest(entry).classification === 'blocked_unknown_or_prohibited_mutation' && !isLurkerRequest(entry)
  );
  if (hasUnknownOrProhibited) result.routeState = 'blocked_unknown_mutation';
  else if (blockedClassifications.includes('blocked_expected_client_setting')) result.routeState = 'blocked_client_setting_prevents_render';
  else if (blockedClassifications.includes('blocked_expected_ack')) result.routeState = 'blocked_ack_prevents_render';
  else if (/lurker|gate|join|verification/.test(error.message)) result.routeState = 'onboarding_required';
  else if (/mutation request/.test(error.message)) result.routeState = 'blocked_unexpected_mutation';
  if (/server_rail_not_detected/.test(error.message)) result.latestRunResult = 'server_rail_not_detected';
  else if (/folder-control count|folder tooltips|guild anchor/.test(error.message)) result.latestRunResult = 'navigation_selector_failure';
  else if (hasUnknownOrProhibited) result.latestRunResult = 'blocked_unknown_mutation';
  else if (blockedClassifications.includes('blocked_expected_client_setting')) result.latestRunResult = 'blocked_client_setting_prevents_render';
  else if (blockedClassifications.includes('blocked_expected_ack')) result.latestRunResult = 'acknowledgement_blocked';
  else if (/lurker|gate|join|verification/.test(error.message)) result.latestRunResult = 'interstitial_or_gate';
  else if (/mutation request/.test(error.message)) result.latestRunResult = 'unexpected_mutation_blocked';
  if (page && result.guildIndicatorBefore?.observable && !result.guildIndicatorAfter) {
    result.guildIndicatorAfter = await readGuildIndicator(page).catch(() => ({ observable: false }));
    result.guildIndicatorUnchanged = JSON.stringify(result.guildIndicatorBefore) === JSON.stringify(result.guildIndicatorAfter);
  }
  if (result.guildIndicatorUnchanged === false) result.externalDiscordStateChanged = true;
} finally {
  result.blockedRequests = networkBlocks.map((entry) => ({
    ...classifyDiscordBlockedRequest(entry),
    method: entry.method,
    hasBody: Boolean(entry.hasBody),
    bodyByteLength: Number.isInteger(entry.bodyByteLength) ? entry.bodyByteLength : null,
    requestStage: entry.requestContext || null,
    blockedAt: entry.blockedAt,
    lurkerRequest: isLurkerRequest(entry)
  }));
  result.blockedExpectedAcks = result.blockedRequests.filter((entry) => entry.classification === 'blocked_expected_ack');
  result.blockedExpectedClientSettings = result.blockedRequests.filter((entry) => entry.classification === 'blocked_expected_client_setting');
  result.prohibitedSuccessfulResponses = prohibitedResponses.map((entry) => ({
    method: entry.method,
    path: (() => { try { return `${new URL(entry.url).pathname}${new URL(entry.url).search}`; } catch { return entry.url; } })(),
    status: entry.status,
    observedAt: entry.observedAt
  }));
  result.storageStateSave = process.env.DISCORD_READONLY_NO_SESSION_SAVE !== '1' && shouldSaveDiscordSession(result, page?.url())
    ? await saveStorageState(context).catch((error) => ({
    storageStatePath,
    error: error.message || String(error)
  }))
    : { storageStatePath, skipped: true, reason: 'Preserved prior session after an unsuccessful or unsafe read' };
  await context.close();
  const logPath = path.join(logDir, `ui-native-${mode}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await fs.writeFile(logPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ...result, logPath }, null, 2));
  if (result.status === 'failed_closed') process.exitCode = 2;
}
