function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

function percent(value) {
  if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim()))
    return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
}

function text(value, limit = 240) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : null;
}

function periodHours(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

const PLANS = new Set(['free', 'pro', 'ultra', 'ultra-lite', 'unknown']);

export function parseAntigravityUsage(output) {
  try {
    const input = JSON.parse(output);
    if (!input || !Array.isArray(input.accounts)) return [];
    const seen = new Set();
    return input.accounts
      .filter((entry) => {
        if (
          !entry ||
          typeof entry.id !== 'string' ||
          !/^[a-f0-9]{20}$/.test(entry.id) ||
          !['ok', 'error'].includes(entry.status) ||
          seen.has(entry.id)
        )
          return false;
        seen.add(entry.id);
        return true;
      })
      .map((entry) => ({
        id: entry.id,
        checkedAt: timestamp(entry.checkedAt),
        attemptedAt: timestamp(entry.attemptedAt),
        status: entry.status,
        plan: typeof entry.plan === 'string' && PLANS.has(entry.plan) ? entry.plan : null,
        tierName: text(entry.tierName, 80),
        error:
          typeof entry.error === 'string' &&
          /^(http-\d{3}|provider-unavailable|invalid-quota-or-credential)$/.test(entry.error)
            ? entry.error
            : null,
        windows: (Array.isArray(entry.windows) ? entry.windows : [])
          .filter(
            (window, index, windows) =>
              window &&
              ['five_hour', 'weekly'].includes(window.kind) &&
              windows.findIndex((item) => item?.kind === window.kind) === index
          )
          .map((window) => ({
            kind: window.kind,
            usedPercent: percent(window.usedPercent),
            resetAt: timestamp(window.resetAt),
          })),
        groups: (Array.isArray(entry.groups) ? entry.groups : [])
          .filter((group) => group && typeof group === 'object')
          .map((group, groupIndex) => {
            const label = text(group.label, 80) ?? `Quota Group ${groupIndex + 1}`;
            const id = text(group.id, 64) ?? `group-${groupIndex + 1}`;
            const windows = (Array.isArray(group.windows) ? group.windows : [])
              .filter((window) => window && typeof window === 'object')
              .map((window, windowIndex) => ({
                id: text(window.id, 64) ?? `${id}-${windowIndex + 1}`,
                kind: ['five_hour', 'weekly'].includes(window.kind) ? window.kind : null,
                label: text(window.label, 80) ?? 'Limit',
                usedPercent: percent(window.usedPercent),
                resetAt: timestamp(window.resetAt),
                periodHours: periodHours(window.periodHours),
              }));
            return {
              id,
              label,
              description: text(group.description, 240),
              windows,
            };
          })
          .filter((group) => group.windows.length > 0),
      }));
  } catch {
    return [];
  }
}
