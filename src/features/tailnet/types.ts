export type QuotaWindow = {
  kind: 'five_hour' | 'weekly';
  usedPercent: number | null;
  resetAt: string | null;
  state: string;
};

export type ClaudeUsageWindow = {
  id: string;
  label: string;
  usedPercent: number | null;
  resetAt: string | null;
  periodHours: number | null;
  limitDollars: number | null;
  usedDollars: number | null;
  remainingDollars: number | null;
};

export type ClaudeExtraUsage = {
  enabled: boolean;
  monthlyLimitCents: number | null;
  usedCreditsCents: number | null;
  usedPercent: number | null;
};

/** One read-only limit reset grant as the provider reported it; nothing here redeems it. */
export type ClaudeResetGrant = {
  id: string;
  label: string;
  total: number;
  remaining: number;
  startsAt: string | null;
  expiresAt: string | null;
  /** Provider usage-window keys the grant clears; empty when not reported. */
  clears: string[];
  paused: boolean;
  usableNow: boolean;
  useRequiresLimit: boolean;
};

export type ClaudeManualResets = {
  eligible: boolean;
  atLimit: boolean;
  grants: ClaudeResetGrant[];
};

export type ClaudeUsage = {
  checkedAt: string | null;
  windows: ClaudeUsageWindow[];
  extraUsage: ClaudeExtraUsage | null;
  /** Absent from older helpers; null when the provider block was missing or malformed. */
  manualResets?: ClaudeManualResets | null;
};

export type AntigravityUsageWindow = {
  id: string;
  kind: 'five_hour' | 'weekly' | null;
  label: string;
  usedPercent: number | null;
  resetAt: string | null;
  periodHours: number | null;
};

export type AntigravityUsageGroup = {
  id: string;
  label: string;
  description: string | null;
  windows: AntigravityUsageWindow[];
};

export type AntigravityUsage = {
  checkedAt: string | null;
  attemptedAt: string | null;
  status: 'ok' | 'error';
  plan: 'free' | 'pro' | 'ultra' | 'ultra-lite' | 'unknown' | null;
  tierName: string | null;
  error: string | null;
  groups: AntigravityUsageGroup[];
};

export type Account = {
  id: string;
  provider: 'codex' | 'claude' | 'antigravity';
  alias: string;
  maskedIdentity: string;
  plan: string;
  priority: number;
  /** Share of the five-hour window kept unused; null when the helper does not report it. */
  reserveFiveHourPercent?: number | null;
  inRoster: boolean;
  blocked: boolean;
  paused?: boolean;
  pauseAvailable?: boolean;
  windows: QuotaWindow[];
  lastCheckedAt: string | null;
  claudeUsage?: ClaudeUsage;
  antigravityUsage?: AntigravityUsage;
  quotaSource?: 'scheduler-baseline' | 'provider';
  codexUsage?: {
    checkedAt: string | null;
    attemptedAt: string | null;
    status: 'ok' | 'error';
    error: string | null;
    manualResets?: {
      availableCount: number | null;
      applicableAvailableCount: number | null;
      credits?: { expiresAt: string }[];
    } | null;
  };
};

export type SchedulerPlugin = {
  /** Version registered since the proxy last started; null when the helper could not tell. */
  version: string | null;
  reserveEnforced: boolean;
};

export type ResetPlanState = 'waiting' | 'due' | 'used' | 'expired' | 'failed';

/** One banked reset as the server's reset planner sees it. All strings are untrusted text. */
export type PlannedReset = {
  provider: 'codex' | 'claude';
  /** Codex account id or Claude grant id. */
  useTarget: string;
  label: string;
  expiresAt: string;
  autoUseFrom: string;
  usedPercent: number | null;
  worthUsing: boolean;
  state: ResetPlanState;
  note: string | null;
};

export type ResetPlannerEvent = {
  at: string;
  provider: 'codex' | 'claude';
  kind: string;
  message: string;
};

export type ResetNews = {
  provider: 'codex' | 'claude';
  publishedAt: string;
  title: string;
  url: string | null;
};

export type ResetPlanner = {
  checkedAt: string;
  lastChanceHours: number;
  pushConfigured: boolean;
  calendarAvailable: boolean;
  resets: PlannedReset[];
  events: ResetPlannerEvent[];
  news: ResetNews[];
};

export type ResetUseResult = {
  result: string;
  message: string;
  status?: DashboardStatus;
};

export type DashboardStatus = {
  fetchedAt: string;
  proxy: string;
  claudeTimer: string;
  antigravityTimer?: string;
  accounts: Account[];
  gatewayUrl: string;
  dashboardUrl: string;
  source: string;
  codexUsageRefreshAvailable?: boolean;
  claudeUsageRefreshAvailable?: boolean;
  antigravityUsageRefreshAvailable?: boolean;
  schedulerPlugin?: SchedulerPlugin | null;
  readOnly?: boolean;
  accountControlAvailable?: boolean;
  /** Absent from older helpers; null when the planner block was unreadable. */
  resetPlanner?: ResetPlanner | null;
  policy: {
    mode: string;
    description: string;
    resetProbing: boolean;
  };
};

export type LoginResult = {
  state: string;
  provider?: 'codex' | 'claude' | 'antigravity';
  accountId?: string;
  accountAlias?: string;
  verification?: 'pending' | 'auth-blocked' | 'scheduler-observed';
  url?: string;
  code?: string;
  message: string;
};
