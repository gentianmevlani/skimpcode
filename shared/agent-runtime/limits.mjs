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
  /\bfast motor 402\b/i, // out of credit, whatever the body says
];
const RESET = /\b(?:try again|resets?)\s+(?:at\s+|in\s+)?(\d{1,2}(?::\d{2})?\s?(?:[ap]\.?m\.?)?)/i;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MINUTES = { d: 1440, h: 60, m: 1 };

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
  return /^(?:error:\s*)?(?:you['’]?ve|you have|claude ai|skimpcode cloud paused|usage limit|usage_limit_reached|billing_hard_limit_reached|exceeded max budget|out of (?:extra )?usage|\d+-hour limit|weekly limit|rate limit|quota exceeded|out of usage credits|429\b|RESOURCE_EXHAUSTED\b|insufficient_quota\b)/i.test(text.trim())
    && usageLimit(text).limited;
}

/** When a limit message says the window opens again, as a time after `now`, or null when it does not say. */
export function resetTime(text, now) {
  const valid = (at) => (Number.isFinite(at) ? at : null);
  const iso = /(?:Next login retry at\s+|(?:try again|resets?|available)\s+(?:at\s+|on\s+)?)(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i.exec(text);
  if (iso && Number.isFinite(Date.parse(iso[1]))) return Date.parse(iso[1]);
  const epoch = /\blimit reached\|(\d{10})\b/.exec(text);
  if (epoch) return Number(epoch[1]) * 1000;
  // Codex prints a local date, often with an ordinal day.
  const dated = /(?:try again|resets?)\s+(?:at\s+|on\s+)?([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\s+(\d{1,2}:\d{2}\s*[AP]M)/i.exec(text);
  if (dated) return valid(Date.parse(`${dated[1]} ${dated[2]}, ${dated[3]} ${dated[4].replace(/\s+/g, ' ')}`));
  const timeDated = /(?:try again|resets?)\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*[AP]M)\s+on\s+(?:[A-Za-z]{3,9},?\s+)?([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(text);
  if (timeDated) {
    const raw = timeDated[1].replace(/\s+/g, ' ').trim();
    const time = /:\d{2}/.test(raw) ? raw : raw.replace(/\s*([AP]M)$/i, ':00 $1');
    return valid(Date.parse(`${timeDated[2]} ${timeDated[3]}, ${timeDated[4]} ${time}`));
  }
  // `(?![a-z])` and not `\b`, because Antigravity writes "49h39m49s".
  const span = /\bin\s+((?:\d+\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?)(?![a-z])[\s,]*(?:and\s+)?)+)/i.exec(text);
  if (span) {
    let minutes = 0;
    for (const [, n, unit] of span[1].matchAll(/(\d+)\s*([dhm])/gi)) minutes += Number(n) * MINUTES[unit.toLowerCase()];
    return now + minutes * 60_000;
  }
  const clock = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?/i.exec(usageLimit(text).resetsAt ?? '');
  if (!clock || (!clock[2] && !clock[3])) return null;
  const n = Number(clock[1]);
  const hour = clock[3] ? (n % 12) + (clock[3].toLowerCase() === 'p' ? 12 : 0) : n;
  if (hour > 23 || Number(clock[2]) > 59 || (clock[3] && (n < 1 || n > 12))) return null;
  const at = new Date(now);
  at.setHours(hour, Number(clock[2] ?? 0), 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  const day = /\b(?:try again|resets?)\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?\s+on\s+(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i.exec(text);
  if (day) while (at.getDay() !== DAYS.indexOf(day[1].toLowerCase())) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** " until Dec 26, 4:29 PM", or nothing when the provider did not say. */
export const untilText = (limit) =>
  Number.isFinite(limit?.resetAt)
    ? ` until ${new Date(limit.resetAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, ' ')}`
    : '';
