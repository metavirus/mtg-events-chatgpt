// Routes are observations, not watchlist entries. Never retry a known paused
// route or treat an unlabeled voice/forum/control link as a text destination.
export function chooseDiscordDiscoveryRoutes(rows, { guildId, known, seen, channelLimit, threadLimit }) {
  const grouped = new Map();
  if (!/^\d+$/.test(guildId)) return { channels: [], threads: [] };
  const exactRoute = new RegExp(`^/channels/${guildId}/[0-9]+$`);
  for (const row of rows) {
    if (!exactRoute.test(row.href) || known.has(row.href) || seen.has(row.href)) continue;
    grouped.set(row.href, grouped.has(row.href) ? null : row);
  }
  const eligible = [...grouped.values()].filter((row) => row?.label?.trim())
    .sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
  return {
    channels: eligible.filter((row) => row.kind === 'channel').slice(0, channelLimit),
    threads: eligible.filter((row) => row.kind === 'thread').slice(0, threadLimit)
  };
}

// Diagnostic only: applied after the normal classifier, never used to select
// routes, change classification, or publish excerpts.
export function countDiscordDiagnosticMatches(candidates, term, day, now = new Date()) {
  if (!term) return 0;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const localDay = (value) => {
    const parts = Object.fromEntries(formatter.formatToParts(value).map(({ type, value: part }) => [type, part]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const wantedDay = day || localDay(now);
  const needle = term.toLocaleLowerCase('en-US');
  return candidates.filter(({ timestamp, text }) => timestamp && Number.isFinite(Date.parse(timestamp)) &&
    localDay(new Date(timestamp)) === wantedDay && String(text).toLocaleLowerCase('en-US').includes(needle)).length;
}
