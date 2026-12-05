// Reset planner block from the quota helper. Every field is allowlisted. A malformed top-level field
// or reset makes the whole block null, so the dashboard never shows a guessed plan; a malformed
// event or news item is dropped on its own.

export const RESET_TARGET = {
  codex: /^[a-f0-9]{20}$/,
  claude: /^[a-z0-9_-]{1,40}$/,
};
const RESET_STATES = ['waiting', 'due', 'used', 'expired', 'failed'];
const EVENT_KINDS = [
  'used',
  'not-used',
  'expired',
  'failed',
  'global-reset',
  'early-reset',
  'new-reset',
  'reminder',
];
export const RESET_RESULTS = [
  'reset',
  'nothing_to_reset',
  'no_credit',
  'already_used',
  'already_redeemed',
  'not_limited',
  'cooldown',
  'ineligible',
  'unavailable',
  'error',
];
const MAX_RESETS = 64;
const MAX_EVENTS = 10;
const MAX_NEWS = 5;
const invalid = Symbol('invalid');

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function time(value) {
  return typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value))
    ? value
    : invalid;
}

function text(value, maximum, nullable = false) {
  if (value == null && nullable) return null;
  if (typeof value !== 'string') return invalid;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned && cleaned.length <= maximum ? cleaned : invalid;
}

function provider(value) {
  return value === 'codex' || value === 'claude' ? value : invalid;
}

function resetEntry(entry) {
  if (!object(entry)) return invalid;
  const name = provider(entry.provider);
  if (name === invalid || typeof entry.useTarget !== 'string') return invalid;
  if (!RESET_TARGET[name].test(entry.useTarget)) return invalid;
  const used = entry.usedPercent;
  return {
    provider: name,
    useTarget: entry.useTarget,
    label: text(entry.label, 80),
    expiresAt: time(entry.expiresAt),
    autoUseFrom: time(entry.autoUseFrom),
    usedPercent:
      used === null
        ? null
        : typeof used === 'number' && Number.isFinite(used) && used >= 0 && used <= 100
          ? used
          : invalid,
    worthUsing: typeof entry.worthUsing === 'boolean' ? entry.worthUsing : invalid,
    state: RESET_STATES.includes(entry.state) ? entry.state : invalid,
    note: text(entry.note, 300, true),
  };
}

function event(entry) {
  if (!object(entry)) return invalid;
  return {
    at: time(entry.at),
    provider: provider(entry.provider),
    kind: EVENT_KINDS.includes(entry.kind) ? entry.kind : invalid,
    message: text(entry.message, 300),
  };
}

function news(entry) {
  if (!object(entry)) return invalid;
  return {
    provider: provider(entry.provider),
    publishedAt: time(entry.publishedAt),
    title: text(entry.title, 300),
    // Only https links are kept; the page renders the rest as plain text.
    url: typeof entry.url === 'string' && entry.url.length <= 2048 ? entry.url : null,
  };
}

function bad(item) {
  return item === invalid || Object.values(item).includes(invalid);
}

function list(value, maximum, parse) {
  if (!Array.isArray(value) || value.length > maximum) return invalid;
  const parsed = value.map(parse);
  return parsed.some(bad) ? invalid : parsed;
}

// Events and news are informational and partly come from third-party feeds.
function tolerantList(value, maximum, parse) {
  if (!Array.isArray(value)) return invalid;
  return value.map(parse).filter((item) => !bad(item)).slice(0, maximum);
}

export function parseResetPlanner(output) {
  let input;
  try {
    input = JSON.parse(output);
  } catch {
    return null;
  }
  if (!object(input)) return null;
  const hours = input.lastChanceHours;
  const planner = {
    checkedAt: time(input.checkedAt),
    lastChanceHours:
      typeof hours === 'number' && Number.isFinite(hours) && hours >= 0 && hours <= 168
        ? hours
        : invalid,
    pushConfigured: typeof input.pushConfigured === 'boolean' ? input.pushConfigured : invalid,
    calendarAvailable:
      typeof input.calendarAvailable === 'boolean' ? input.calendarAvailable : invalid,
    resets: list(input.resets, MAX_RESETS, resetEntry),
    events: tolerantList(input.events, MAX_EVENTS, event),
    news: tolerantList(input.news, MAX_NEWS, news),
  };
  return Object.values(planner).includes(invalid) ? null : planner;
}

/** The helper's answer to a reset use, or null when it is missing or malformed. */
export function parseResetResult(output) {
  const line = output.split('\n').find((entry) => entry.startsWith('reset result: '));
  if (!line) return null;
  try {
    const value = JSON.parse(line.slice(14));
    if (!object(value) || !RESET_RESULTS.includes(value.result)) return null;
    const message = text(value.message, 300);
    return { result: value.result, message: message === invalid ? null : message };
  } catch {
    return null;
  }
}
