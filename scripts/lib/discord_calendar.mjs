// Normalize only explicit planning facts. Leave other chatter on the existing
// community-signal path; no model call or Discord write is involved.
const DAY = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const CLOCK = '(\\d{1,2}(?::\\d{2})?\\s*[ap]m)';
const weekDays = DAY.join('|');
const dayPattern = '(' + weekDays + ')s?(?:\\s*/\\s*(' + weekDays + ')s?)?';
const pacific = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Los_Angeles', year:'numeric', month:'2-digit', day:'2-digit'});
const normalize = text => String(text ?? '').replace(/\s+/g,' ').trim();

function time(text) {
  const m = text.match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])m$/i);
  if (!m || +m[1] < 1 || +m[1] > 12 || +(m[2] || 0) > 59) return null;
  return String((+m[1] % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0)).padStart(2,'0') + ':' + (m[2] || '00');
}

function localDay(stamp, delta = 0) {
  const d = new Date(stamp);
  if (!Number.isFinite(+d)) return null;
  const parts = Object.fromEntries(pacific.formatToParts(d).map(({type,value}) => [type,value]));
  return new Date(Date.UTC(+parts.year,+parts.month-1,+parts.day+delta)).toISOString().slice(0,10);
}

// Read the actual post, not model output. This handles self-contained,
// affirmative announcements without turning questions or changes into additions.
export function parseDiscordDatedAnnouncement(candidate) {
  const text = normalize(candidate.text);
  if (!text || text.length >= 360 || /[?]|\b(?:cancel\w*|reschedul\w*|postpon\w*|tentative|maybe|if|moved|instead|correction|not happening)\b/i.test(text)) return null;
  const match = text.match(/^(?:join us for|we(?:'re| are) hosting)\s+(.{1,120}?)\s+on\s+(\d{4}-\d{2}-\d{2}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)\s+at\s+(\d{1,2}(?::\d{2})?\s*[ap]m)\s+at\s+([^.!\n]{1,120})[.!]?$/i);
  if (!match) return null;
  const [,title,rawDate,clock,venue] = match;
  if (/https?:|@|<|>|[\/|;]/i.test(title + venue)) return null;
  const observed = localDay(candidate.timestamp);
  if (!observed) return null;
  const named = rawDate.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i);
  const month = named && ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(named[1].slice(0,3).toLowerCase())+1;
  const date = named ? `${named[3] || observed.slice(0,4)}-${String(month).padStart(2,'0')}-${named[2].padStart(2,'0')}` : rawDate;
  const dateValue = new Date(date+'T00:00:00Z');
  const start = time(clock);
  if (!observed || date < observed || !Number.isFinite(+dateValue) ||
      dateValue.toISOString().slice(0,10) !== date || !start) return null;
  if (!/\b(?:Magic|MTG|Commander|EDH|prerelease|draft|sealed)\b/i.test(title)) return null;
  const format = /\b(?:EDH|Commander)\b/i.test(title) ? 'Commander' :
    /\b(?:sealed|prerelease)\b/i.test(title) ? 'Sealed' : /\bdraft\b/i.test(title) ? 'Draft' : null;
  return {kind:'dated',date,start,title,venue,format};
}

export function parseDiscordPlayMessage(candidate) {
  const text = normalize(candidate.text);
  const body = text.replace(/^.*?\b(?:AM|PM)\s+(?=@|we play|open for)/i,'');
  const bracket = body.match(/\bbrackets?\s*([1-5])\s*[-–/]\s*([1-5])\b/i);
  const schedule = body.match(/\b(?:we play|we meet|we get together)\s+every week[^:]*:\s*(.+)/i);
  if (schedule && (bracket || /\b(?:EDH|Commander)\b/i.test(body))) {
    const range = new RegExp('([^=]+?)\\s*=\\s*' + dayPattern + '\\s*' + CLOCK + '\\s*[-–]\\s*' + CLOCK,'gi');
    const slots = [...schedule[1].matchAll(range)].flatMap(m => {
      const start = time(m[4]), end = time(m[5]);
      const venues = m[1].trim().split(/\s*\/\s*/).filter(Boolean);
      const days = [m[2],m[3]].filter(Boolean).map(d => DAY.indexOf(d.toLowerCase()));
      return start && end && venues.length ? days.map(day => ({day, start, end, venues})) : [];
    });
    if (slots.length) return {kind:'weekly', format:'Commander', bracket:bracket ? bracket[1]+'/'+bracket[2] : null, slots};
  }
  // An affirmative same-week location update resolves a previously saved
  // flexible slot. No time or recurring venue is implied by this wording.
  if (/\b(?:open for|we(?:'re| are) playing)\s+(?:tonight|today|tomorrow)\s+at\b/i.test(body)) {
    const dates = [...body.matchAll(/\b(tonight|today|tomorrow)\s+at\s+([^,.;!?]+)(?=[,.;!?])/gi)].map(m => ({
      date:localDay(candidate.timestamp,m[1].toLowerCase() === 'tomorrow' ? 1 : 0),
      venue:normalize(m[2])
    })).filter(m => m.date && m.venue);
    if (dates.length) return {kind:'locations', dates};
  }
  return null;
}

export function parseDiscordEventDialog(text, observedAt, {store=false}={}) {
  const observed = localDay(observedAt);
  if (!observed) return [];
  const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const lines = String(text || '').split(/\r?\n/).map(normalize).filter(Boolean);
  const header = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\s*[·•]\s*(\d{1,2}(?::\d{2})?\s*[AP]M)$/i;
  const positions = lines.flatMap((line,i) => header.test(line) ? [i] : []);
  return positions.flatMap((i,p) => {
    const h = lines[i].match(header), year = Number(observed.slice(0,4));
    const month = months.indexOf(h[2].slice(0,3).toLowerCase());
    if (month < 0 || +h[3] < 1 || +h[3] > 31) return [];
    const date = [year,year+1].map(y => new Date(Date.UTC(y,month,+h[3])))
      .find(d => d.getUTCMonth() === month && DAY[d.getUTCDay()].slice(0,3) === h[1].toLowerCase() && d.toISOString().slice(0,10) >= observed);
    if (!date || +date - Date.parse(observed) > 366 * 86400000) return [];
    const cardLines = lines.slice(i+1,positions[p+1]);
    // The Events dialog flattens recurring-series controls into the card text.
    // They are neither the title nor the venue, even when placed at the edges.
    const chrome = /^(?:created by\b|\d+$|(?:interested|going|copy link|event details|share|more|events in series)\s*$|repeats every\b)/i;
    const body = cardLines.filter(line => !chrome.test(line));
    const [title,...rest] = body;
    const venue = rest.at(-1);
    const eventText = [title,...rest.slice(0,-1)].join(' ');
    if (store && !/\b(?:Magic|MTG|EDH|Commander)\b/i.test(eventText)) return [];
    const format = /\b(?:EDH|Commander)\b/i.test(eventText) ? 'Commander' :
      /\bprerelease\b/i.test(eventText) ? 'Sealed' : /\bdraft\b/i.test(eventText) ? 'Draft' : null;
    // Organizer cards can explicitly be about Magic without naming a format.
    // Do not infer Commander from the community or from the venue name.
    const unspecifiedMagic = cardLines.some(line => /^created by\s+\S/i.test(line)) &&
      /\b(?:Magic|MTG)\b/i.test(eventText);
    const start = time(h[4]);
    return title && venue && rest.length >= 2 && start && (format || unspecifiedMagic) ? [{
      kind:'dated', date:date.toISOString().slice(0,10), start, title, venue, format
    }] : [];
  });
}

export function collectDiscordCalendar(events, now = new Date().toISOString()) {
  const proposals = new Map();
  for (const result of events) {
    if (!['community','venue'].includes(result.entityType) || !result.entityId || result.externalDiscordStateChanged !== false ||
        result.prohibitedSuccessfulResponses?.length) continue;
    const base = {community:result.entityId, name:result.serverName, source_id:result.profileSourceId, rowId:result.rowId};
    if (result.entityType === 'venue') base.entity_type = 'venue';
    if (result.routeState === 'ui_native_events_detail_read_verified') {
      const guild = result.channelUrl?.match(/\/channels\/(\d+)\//)?.[1];
      if (!guild) continue;
      for (const plan of parseDiscordEventDialog(result.calendarDialog, now, {store:result.entityType==='venue'})) {
        const id = [guild,plan.date,plan.start,plan.title].join(':');
        proposals.set(id,{...base,url:'https://discord.com/channels/'+guild,evidence_id:id,plan});
      }
    } else if (result.routeState === 'ui_native_read_verified') {
      const paths = [{href:new URL(result.channelUrl).pathname, findingCandidates:result.findingCandidates,
        interpretationEvidence:result.interpretationEvidence},
        ...(result.discovery?.reads || []), ...(result.forum?.posts || [])];
      for (const {href,findingCandidates,interpretationEvidence} of paths) {
        if (!/^\/channels\/\d+\/\d+$/.test(href)) continue;
        for (const candidate of interpretationEvidence || []) {
          if (!/^\d+$/.test(candidate.messageId || '') || !candidate.timestamp ||
              (/^\d+$/.test(result.priorMessageId || '') && BigInt(candidate.messageId)<=BigInt(result.priorMessageId))) continue;
          const plan = parseDiscordDatedAnnouncement({text:candidate.modelExcerpt,timestamp:candidate.timestamp});
          if (!plan) continue;
          if (result.entityType==='venue' && !/\b(?:Magic|MTG|EDH|Commander)\b/i.test(plan.title)) continue;
          const id = candidate.messageId;
          proposals.set(id,{...base,url:'https://discord.com'+href+'/'+id,evidence_id:id,plan});
        }
        // Weekly play groups and rotating hosts are community-specific.
        if (result.entityType !== 'community') continue;
        for (const candidate of findingCandidates || []) {
          if (!/^\d+$/.test(candidate.messageId || '') || !candidate.timestamp) continue;
          const plan = parseDiscordPlayMessage(candidate);
          if (!plan) continue;
          const id = candidate.messageId;
          proposals.set(id,{...base,url:'https://discord.com'+href+'/'+id,evidence_id:id,plan});
        }
      }
    }
  }
  const order = {dated:0,weekly:1,locations:2};
  return [...proposals.values()].sort((a,b) => order[a.plan.kind]-order[b.plan.kind]);
}

export function deliverDiscordCalendar(packets, publish) {
  const result = {attempted:packets.length,saved:0,review:0,expired:0,failed:0,failures:[],occurrences:[]};
  for (const item of packets) {
    try {
      const reply = publish(item);
      const outcome = typeof reply === 'string' ? reply : reply?.outcome;
      if (!['saved','review','expired'].includes(outcome)) throw new Error('Unconfirmed acceptance');
      if (item.plan.kind === 'dated' && outcome === 'saved' &&
          (!/^[a-zA-Z0-9_-]+$/.test(reply?.occurrenceId || '') || typeof reply.created !== 'boolean')) {
        throw new Error('Missing dated calendar receipt');
      }
      result[outcome]++;
      if (outcome === 'saved' && /^[a-zA-Z0-9_-]+$/.test(reply?.occurrenceId || '')) {
        result.occurrences.push({occurrenceId:reply.occurrenceId, created:reply.created === true});
      }
    } catch {
      result.failed++;
      result.failures.push({rowId:item.rowId,evidenceId:item.evidence_id,reason:'Calendar write not confirmed; recheck this source before advancing its cursor.'});
    }
  }
  return result;
}
