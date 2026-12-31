/**
 * Reads what agents and providers say when a plan or a key is used up, and when it opens again.
 * One reader for the terminal, the desktop app and background agents. No Node imports: the app's window uses it too.
 */
const LIMIT = [
  /\busage limit (?:reached|exceeded|hit)\b|^usage limit[.!]?$/i,
  /\b(?:you['’]?ve|you have)\s+(?:hit|reached)\s+your\s+(?:(?:usage|weekly|daily|monthly|session|\d+-hour)\s+)?limit\b/i,
  /\b(?:insufficient_quota|rate_limit_exceeded|usage_limit_reached|billing_hard_limit_reached|quota_exceeded|tokens_exceeded|rate_limit_error|overloaded_error|insufficient credits|credits? balance is too low)\b/i,
  /\bHTTP (?:402|429)\b/i,
  /\b\d+-hour limit reached\b|\bweekly limit reached\b/i, // Claude plan windows
  /\bhit your (?:\d+-hour|weekly) limit\b|\bout of (?:extra )?usage(?: credits)?\b/i, // Claude Code: "You've hit your 5-hour limit · resets … · out of usage credits"
  /\b(?:exceeded|reached) max budget\b/i,
  /\bSkimpCode Cloud paused\b|\bremaining allowance\b|\b(?:monthly|token|credit|seat) allowance (?:reached|exceeded|exhausted)\b/i,
  /\bRESOURCE_EXHAUSTED\b/, // Gemini / Google APIs
  /\brate limit (?:reached|exceeded)\b|\bfree-models-per-day\b/i,
  /\bexceeded your current quota\b|\bquota (?:exceeded|reached|exhausted)\b|\b(?:token|daily|monthly|spend|plan) quota (?:exceeded|reached|exhausted)\b|\bexhausted your (?:[\w-]+\s+){0,4}(?:quota|limit|credits?|allowance)\b/i,
  /\b429\b[^\n]*\b(?:too many requests|quota|rate|allowance|limit)\b/i,
  /\b402\b[^\n]*\b(?:credits?|payment|quota|balance|allowance)\b/i,
  /\b(?:requests?|tokens?) per (?:minute|hour|day) limit (?:reached|exceeded)\b/i,
  /\b(?:key|spend(?:ing)?|credit) limit (?:reached|exceeded)\b|\breached (?:your |its |the )?(?:monthly |daily )?(?:spend(?:ing)?|credit|key) limit\b|\brequires more credits\b|\bused all available credits\b/i,
  /\bVercel Token Pass (?:credits are|5-hour limit is) used up\b/i,
  /\bfast motor 402\b/i, // out of credit, whatever the body says
];
const RESET = /\b(?:try again|resets?)\s+(?:at\s+|in\s+)?(\d{1,2}(?::\d{2})?\s?(?:[ap]\.?m\.?)?)/i;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MINUTES = { d: 1440, h: 60, m: 1 };

function parseClock(raw) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?(?:\.?m\.?)?$/i.exec(String(raw ?? '').trim());
  if (!m || (!m[2] && !m[3])) return null;
  const n = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const hour = m[3] ? (n % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0) : n;
  if (hour > 23 || minute > 59 || (m[3] && (n < 1 || n > 12))) return null;
  return { hour, minute };
}

function normalizeTz(raw) {
  const tz = String(raw ?? '').trim().replace(/^\(|\)$/g, '').trim();
  if (!tz) return null;
  if (/^(?:UTC|GMT|Z)$/i.test(tz)) return 'UTC';
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(tz)) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

function zonedParts(ms, tz) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: DAYS.indexOf(String(parts.weekday ?? '').slice(0, 3).toLowerCase()),
  };
}

function wallClockToEpoch(year, month, day, hour, minute, tz) {
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  if (!tz) {
    const local = new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
    return Number.isFinite(local) ? local : null;
  }
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  if (tz === 'UTC') return Number.isFinite(target) ? target : null;
  let guess = target;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(guess, tz);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const delta = target - shown;
    if (delta === 0) break;
    guess += delta;
  }
  return Number.isFinite(guess) ? guess : null;
}

export function usageLimit(text) {
  const said = String(text ?? '');
  if (!LIMIT.some((pattern) => pattern.test(said))) return { limited: false, resetsAt: null };
  return { limited: true, resetsAt: said.match(RESET)?.[1]?.trim().replace(/\.$/, '') ?? null };
}

/**
 * Whether a reply is nothing but a limit notice. Successful answers come through here too, so one that only
 * talks about limits must not count.
 */
export function isUsageLimitNotice(text) {
  if (!text || text.length > 600) return false;
  return /^(?:error:\s*)?(?:you['’]?ve|you have|your (?:vercel token pass|credit balance|team)|claude ai|antigravity:|skimpcode cloud paused|usage limit|usage_limit_reached|billing_hard_limit_reached|exceeded max budget|out of (?:extra )?usage|\d+-hour limit|weekly limit|rate limit|rate_limit_(?:exceeded|error)|overloaded_error|quota exceeded|quota_exceeded|tokens_exceeded|individual quota|insufficient credits|out of usage credits|(?:http\s+)?(?:402|429)\b|RESOURCE_EXHAUSTED\b|insufficient_quota\b)/i.test(text.trim())
    && usageLimit(text).limited;
}

/** When a limit message says the window opens again, as a time after `now`, or null when it does not say. */
export function resetTime(text, now) {
  const said = String(text ?? '');
  const iso = /(?:Next login retry at\s+|(?:try again|resets?|available)\s+(?:at\s+|on\s+)?)(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i.exec(said);
  if (iso && Number.isFinite(Date.parse(iso[1]))) return Date.parse(iso[1]);
  const epoch = /\blimit reached\|(\d{10})\b/.exec(said);
  if (epoch) return Number(epoch[1]) * 1000;
  // Dated reset with explicit year (e.g. Codex: "Try again at Dec 11th, 2026 3:16 PM", optionally with UTC / IANA zone).
  const dated = /(?:try again|resets?|available)\s+(?:at\s+|on\s+)?(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+)?([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:,?\s+at\s+|\s+)(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)(?:\s*(?:\(([^()\r\n]{2,64})\)|\b(UTC|GMT)\b))?/i.exec(said);
  if (dated) {
    const month = MONTHS[dated[1].toLowerCase()];
    const clock = parseClock(dated[4]);
    if (month && clock) {
      return wallClockToEpoch(Number(dated[3]), month, Number(dated[2]), clock.hour, clock.minute, normalizeTz(dated[5] || dated[6]));
    }
  }
  const timeDated = /(?:try again|resets?|available)\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)\s+on\s+(?:[A-Za-z]{3,9},?\s+)?([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:\s*(?:\(([^()\r\n]{2,64})\)|\b(UTC|GMT)\b))?/i.exec(said);
  if (timeDated) {
    const month = MONTHS[timeDated[2].toLowerCase()];
    const clock = parseClock(timeDated[1]);
    if (month && clock) {
      return wallClockToEpoch(Number(timeDated[4]), month, Number(timeDated[3]), clock.hour, clock.minute, normalizeTz(timeDated[5] || timeDated[6]));
    }
  }
  // Year-less monthly date reset (e.g. Claude Code weekly: "resets Dec 29, 3pm (America/Denver)" or "Try again at 3:16 PM on Dec 29 (America/Denver)").
  const resolveMonthDay = (monthName, dayStr, timeStr, tzRaw) => {
    const month = MONTHS[monthName.toLowerCase()];
    const clock = parseClock(timeStr);
    if (!month || !clock) return null;
    const tz = normalizeTz(tzRaw);
    const baseYear = tz ? zonedParts(now, tz).year : new Date(now).getFullYear();
    const day = Number(dayStr);
    let at = wallClockToEpoch(baseYear, month, day, clock.hour, clock.minute, tz);
    if (at === null || at <= now) {
      for (let offset = 1; offset <= 4; offset++) {
        const next = wallClockToEpoch(baseYear + offset, month, day, clock.hour, clock.minute, tz);
        if (next !== null && next > now) {
          at = next;
          break;
        }
      }
    }
    return at;
  };
  const monthDated = /(?:try again|resets?|available)\s+(?:at\s+|on\s+)?(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+)?([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,\s*(?:at\s+)?|\s+at\s+|\s+)(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)(?:\s*(?:\(([^()\r\n]{2,64})\)|\b(UTC|GMT)\b))?/i.exec(said);
  if (monthDated) {
    const at = resolveMonthDay(monthDated[1], monthDated[2], monthDated[3], monthDated[4] || monthDated[5]);
    if (at !== null) return at;
  }
  const timeMonthDated = /(?:try again|resets?|available)\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)\s+on\s+(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+)?([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:\(([^()\r\n]{2,64})\)|\b(UTC|GMT)\b))?/i.exec(said);
  if (timeMonthDated) {
    const at = resolveMonthDay(timeMonthDated[2], timeMonthDated[3], timeMonthDated[1], timeMonthDated[4] || timeMonthDated[5]);
    if (at !== null) return at;
  }
  // Anchored relative reset span (`(?![a-z])` and not `\b`, because Antigravity writes "49h39m49s").
  const span = /\b(?:(?:try again|retry|resets?|available|wait|back|again|opens?)\s+in|(?:try again|retry|available)\s+after)\s+((?:\d+\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)(?![a-z])[\s,]*(?:and\s+)?)+)/i.exec(said);
  if (span) {
    let minutes = 0;
    let seconds = 0;
    for (const [, n, unit] of span[1].matchAll(/(\d+)\s*([dhms])/gi)) {
      const u = unit.toLowerCase();
      if (u === 's') seconds += Number(n);
      else minutes += Number(n) * MINUTES[u];
    }
    if (minutes > 0) return now + minutes * 60_000;
    if (seconds > 0) return now + seconds * 1000;
  }
  const retryAfter = /\bretry[-_ ]after\s*[:=]\s*(\d+)\b/i.exec(said);
  if (retryAfter && Number(retryAfter[1]) > 0) return now + Number(retryAfter[1]) * 1000;
  if (!usageLimit(said).limited) return null;
  const clockMatch = /\b(?:try again|resets?)\s+(?:at\s+|in\s+)?(\d{1,2}(?::\d{2})?\s?(?:[ap]\.?m\.?)?)(?:\s+on\s+(sun|mon|tue|wed|thu|fri|sat)[a-z]*)?(?:\s*(?:\(([^()\r\n]{2,64})\)|\b(UTC|GMT)\b))?(?:\s+on\s+(sun|mon|tue|wed|thu|fri|sat)[a-z]*)?/i.exec(said);
  const clock = parseClock(clockMatch?.[1]);
  if (!clock) return null;
  const tz = normalizeTz(clockMatch?.[3] || clockMatch?.[4]);
  const dayWord = clockMatch?.[2] || clockMatch?.[5];
  const targetDay = dayWord ? DAYS.indexOf(dayWord.toLowerCase()) : -1;
  if (!tz) {
    const at = new Date(now);
    at.setHours(clock.hour, clock.minute, 0, 0);
    if (at.getTime() <= now) at.setDate(at.getDate() + 1);
    if (targetDay >= 0) while (at.getDay() !== targetDay) at.setDate(at.getDate() + 1);
    return at.getTime();
  }
  const p = zonedParts(now, tz);
  let y = p.year;
  let mo = p.month;
  let d = p.day;
  let at = wallClockToEpoch(y, mo, d, clock.hour, clock.minute, tz);
  if (at === null) return null;
  const stepDay = () => {
    const next = new Date(Date.UTC(y, mo - 1, d + 1));
    y = next.getUTCFullYear();
    mo = next.getUTCMonth() + 1;
    d = next.getUTCDate();
    at = wallClockToEpoch(y, mo, d, clock.hour, clock.minute, tz);
  };
  if (at <= now) stepDay();
  if (targetDay >= 0) {
    for (let i = 0; i < 7 && at !== null && zonedParts(at, tz).weekday !== targetDay; i++) stepDay();
  }
  return at;
}

/** " until Dec 26, 4:29 PM", or nothing when the provider did not say. */
export const untilText = (limit) =>
  Number.isFinite(limit?.resetAt)
    ? ` until ${new Date(limit.resetAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, ' ')}`
    : '';
