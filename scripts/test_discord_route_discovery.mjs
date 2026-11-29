import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseDiscordDiscoveryRoutes, countDiscordDiagnosticMatches } from './lib/discord_route_discovery.mjs';
import { deriveOverallOutcome, discordHistoryGap } from './run_discord_daily_survey.mjs';

const row = (id, kind, active = false, guild = '21') => ({
  href: `/channels/${guild}/${id}`, label: `Route ${id}`, kind, active
});

test('discovers exact same-guild text and thread routes, within independent budgets', () => {
  const results = chooseDiscordDiscoveryRoutes([
    row(1, 'channel'), row(2, 'channel', true), row(3, 'thread', true),
    row(4, 'thread'), row(5, 'channel', true, '22'), row(6, null),
    row(7, 'channel', true), row(8, 'thread', true)
  ], {
    guildId: '21', known: new Set(['/channels/21/7']), seen: new Set(['/channels/21/8']),
    channelLimit: 1, threadLimit: 1
  });
  assert.deepEqual(results, { channels: [row(2, 'channel', true)], threads: [row(3, 'thread', true)] });
});

test('rejects an ambiguous link even if just one copy has a text label', () => {
  const options = { guildId: '21', known: new Set(), seen: new Set(), channelLimit: 2, threadLimit: 2 };
  for (const rows of [[row(1, null), row(1, 'channel')], [row(1, 'channel'), row(1, null)]]) {
    assert.deepEqual(chooseDiscordDiscoveryRoutes(rows, options), { channels: [], threads: [] });
  }
});

test('the optional diagnostic counts only the local survey day', () => {
  const messages = [
    { timestamp: '2026-11-29T01:00:00Z', text: 'Local meetup' },
    { timestamp: '2026-11-28T07:59:00Z', text: 'local meetup' },
    { timestamp: 'invalid', text: 'local meetup' },
    { timestamp: '2026-11-29T01:00:00Z', text: 'Different text' }
  ];
  assert.equal(countDiscordDiagnosticMatches(messages, 'LOCAL MEETUP', '2026-11-28'), 1);
  assert.equal(countDiscordDiagnosticMatches(messages, ''), 0);
});

test('a newer bounded history window cannot silently advance an older cursor', () => {
  const window = { firstSeenMessageId: '1576292103175151737', lastSeenMessageId: '1576355305929834815', messageCount: 9 };
  assert.equal(discordHistoryGap('1576292103175151736', window), true);
  assert.equal(discordHistoryGap(window.firstSeenMessageId, window), false);
  assert.equal(discordHistoryGap(null, window), false);
  assert.equal(deriveOverallOutcome({ selectedCount: 1, results: [{ historyGap: true }] }), 'partial_success');
  assert.equal(deriveOverallOutcome({ selectedCount: 0, results: [] }), 'failed');
});
