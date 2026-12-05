import type { PlannedReset, ResetPlanner } from './types';

/** States in which a reset can still be used; the server refuses the rest. */
export function resetUsable(entry: PlannedReset): boolean {
  return entry.state !== 'used' && entry.state !== 'expired';
}

function prefer(entries: PlannedReset[]): PlannedReset | null {
  return entries.find(resetUsable) ?? entries[0] ?? null;
}

/** The planner entry for one Codex expiry group; credits with the same expiry share one plan. */
export function codexPlannedReset(
  planner: ResetPlanner | null | undefined,
  accountId: string,
  expires: number
): PlannedReset | null {
  return prefer(
    (planner?.resets ?? []).filter(
      (entry) =>
        entry.provider === 'codex' &&
        entry.useTarget === accountId &&
        Date.parse(entry.expiresAt) === expires
    )
  );
}

export function claudePlannedReset(
  planner: ResetPlanner | null | undefined,
  grantId: string
): PlannedReset | null {
  return prefer(
    (planner?.resets ?? []).filter(
      (entry) => entry.provider === 'claude' && entry.useTarget === grantId
    )
  );
}

export function resetUseConfirmation(entry: PlannedReset): string {
  return entry.provider === 'codex'
    ? `Use one banked reset on ${entry.label} now? Codex resets only apply when a limit is more than 20% used; otherwise nothing is used.`
    : 'Use this Claude reset now? It clears only the limits listed for it above. At low usage most of its value is wasted.';
}

/** Calendar feed addresses on the dashboard's own host, or null when the address is unusable. */
export function calendarLinks(
  dashboardUrl: string
): { subscribe: string; download: string } | null {
  try {
    const url = new URL(dashboardUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return {
      subscribe: `webcal://${url.host}/resets.ics`,
      download: `${url.protocol}//${url.host}/resets.ics`,
    };
  } catch {
    return null;
  }
}

/** Untrusted news links are only followed when they use https. */
export function safeLink(url: string | null): string | null {
  return url && url.startsWith('https://') ? url : null;
}
