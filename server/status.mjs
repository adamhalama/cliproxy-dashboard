import { createHash } from 'node:crypto';
import { parseAntigravityUsage } from './antigravity-usage.mjs';
import { parseClaudeUsage } from './claude-usage.mjs';
import { parseCodexUsage } from './codex-usage.mjs';
import { parseResetPlanner } from './reset-planner.mjs';

export function accountId(filename) {
  return createHash('sha256').update(filename).digest('hex').slice(0, 20);
}

function percentage(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
}

function timestamp(value) {
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

export function parseStatus(output, fetchedAt = new Date().toISOString()) {
  const accounts = [];
  const authFiles = new Map();
  let account = null;
  let proxy = 'unknown';
  let claudeTimer = 'unknown';
  let antigravityTimer;
  let claudeUsage;
  let codexUsage = [];
  let antigravityUsage = [];
  let codexUsageRefreshAvailable = false;
  let claudeUsageRefreshAvailable = false;
  let antigravityUsageRefreshAvailable = false;
  let schedulerPlugin = null;
  let accountControl = null;
  let resetPlanner;
  for (const line of output.split('\n')) {
    if (line.startsWith('cliproxy: ')) proxy = line.slice(10).trim();
    else if (line.startsWith('claude-quota-probe.timer: ')) claudeTimer = line.slice(25).trim();
    else if (line.startsWith('antigravity-quota-usage.timer: '))
      antigravityTimer = line.slice(31).trim();
    else if (line.startsWith('account control: ')) {
      accountControl = null;
      try {
        const control = JSON.parse(line.slice(17));
        const seen = new Set();
        if (
          typeof control?.available === 'boolean' &&
          Array.isArray(control.accounts) &&
          control.accounts.every((entry) => {
            if (
              !entry ||
              !['codex', 'claude', 'antigravity'].includes(entry.provider) ||
              typeof entry.id !== 'string' ||
              !(
                new RegExp(`^${entry.provider}-[A-Za-z0-9._@+-]+\\.json$`).test(entry.id) ||
                (entry.provider === 'antigravity' && entry.id === 'antigravity.json')
              ) ||
              typeof entry.paused !== 'boolean' ||
              seen.has(entry.id)
            )
              return false;
            seen.add(entry.id);
            return true;
          })
        )
          accountControl = control;
      } catch {
        accountControl = null;
      }
    } else if (line.startsWith('reset planner: ')) resetPlanner = parseResetPlanner(line.slice(15));
    else if (line.startsWith('claude usage: ')) claudeUsage = parseClaudeUsage(line.slice(14));
    else if (line.startsWith('codex scheduler plugin: ')) {
      // An unknown version is printed as prose; only a bare version proves what is running.
      const version =
        line
          .slice(24)
          .trim()
          .match(/^[0-9][A-Za-z0-9.+-]*$/)?.[0] ?? null;
      schedulerPlugin = { version, reserveEnforced: /-local-reserve\b/.test(version ?? '') };
    } else if (line === 'codex usage collector: available') codexUsageRefreshAvailable = true;
    else if (line === 'claude usage collector: available') claudeUsageRefreshAvailable = true;
    else if (line === 'antigravity usage collector: available')
      antigravityUsageRefreshAvailable = true;
    else if (line.startsWith('codex usage: ')) codexUsage = parseCodexUsage(line.slice(13));
    else if (line.startsWith('antigravity usage: '))
      antigravityUsage = parseAntigravityUsage(line.slice(19));
    else if (/^antigravity(?:-[A-Za-z0-9._@+-]+)?\.json$/.test(line)) {
      account = null;
      const identity =
        line === 'antigravity.json'
          ? 'Server Gemini account'
          : line
              .replace(/^antigravity-/, '')
              .replace(/\.json$/, '')
              .replace(
                /([A-Za-z0-9._+-])[A-Za-z0-9._+-]*@([A-Za-z0-9])[A-Za-z0-9.-]*/g,
                '$1•••@$2•••'
              );
      const entry = {
        id: accountId(line),
        provider: 'antigravity',
        alias: 'Gemini subscription',
        maskedIdentity: identity,
        plan: 'Gemini',
        priority: 0,
        inRoster: true,
        blocked: false,
        windows: [],
        lastCheckedAt: null,
        quotaSource: 'provider',
      };
      accounts.push(entry);
      authFiles.set(entry.id, line);
    } else if (/^codex-[A-Za-z0-9._@+-]+\.json$/.test(line)) {
      // The scheduler treats any -plus.json login as Plus, so test that suffix first.
      const plan = /-plus\.json$/i.test(line)
        ? 'Plus'
        : line.includes('prolite')
          ? 'Business Pro Lite'
          : line.endsWith('-team.json')
            ? 'Team'
            : 'Codex';
      const identity = line
        .replace(/^codex-(?:[a-f0-9]+-)?/, '')
        .replace(/-(?:self-serve-business-prolite|team|plus)\.json$/i, '');
      account = {
        id: accountId(line),
        provider: 'codex',
        alias: plan,
        maskedIdentity: identity.replace(
          /([A-Za-z0-9._+-])[A-Za-z0-9._+-]*@([A-Za-z0-9])[A-Za-z0-9.-]*/g,
          '$1•••@$2•••'
        ),
        plan,
        priority: 0,
        reserveFiveHourPercent: null,
        inRoster: false,
        blocked: false,
        windows: [],
        lastCheckedAt: null,
        quotaSource: 'scheduler-baseline',
      };
      accounts.push(account);
      authFiles.set(account.id, line);
    } else if (account && line.startsWith('  alias: ')) {
      // Helpers before the reserve plugin omit the reserve field; keep that distinct from 0%.
      const match = line.match(
        /^  alias: (.*?)  priority: (-?\d+)(?:  reserve 5h: (\d{1,2})%)?  in roster: (true|false)$/
      );
      if (match) {
        account.alias = match[1] === '-' ? account.plan : match[1];
        account.priority = Number(match[2]);
        account.reserveFiveHourPercent = match[3] === undefined ? null : Number(match[3]);
        account.inRoster = match[4] === 'true';
      }
    } else if (account && /^  (five_hour|weekly):/.test(line)) {
      const match = line.match(
        /^  (five_hour|weekly): ([A-Za-z]+), used ([\d.]+|null)%, resets (.+)$/
      );
      if (match) {
        account.windows.push({
          kind: match[1],
          state: match[2],
          usedPercent: null,
          resetAt: timestamp(match[4]),
        });
        if (/AuthBlocked|Disabled|Failed|Error/i.test(match[2])) account.blocked = true;
      }
    } else if (line.startsWith('claude: ')) {
      account = null;
      const match = line.match(
        /^claude: ([a-z_]+), used ([\d.]+)%, resets (.*?), last check (.*?), last probe /
      );
      if (match)
        accounts.push({
          id: 'claude-subscription',
          provider: 'claude',
          alias: 'Claude subscription',
          maskedIdentity: 'Server Claude account',
          plan: 'Claude',
          priority: 0,
          inRoster: true,
          blocked: /error|failed|blocked/.test(match[1]) || line.includes(', error:'),
          windows: [
            {
              kind: 'five_hour',
              state: match[1],
              usedPercent: percentage(match[2]),
              resetAt: timestamp(match[3]),
            },
          ],
          lastCheckedAt: timestamp(match[4]),
        });
      else if (line !== 'claude: no state file')
        accounts.push({
          id: 'claude-subscription',
          provider: 'claude',
          alias: 'Claude subscription',
          maskedIdentity: 'Server Claude account',
          plan: 'Claude',
          priority: 0,
          inRoster: true,
          blocked: /error|failed|blocked/i.test(line),
          windows: [],
          lastCheckedAt: null,
        });
    }
  }
  for (const entry of codexUsage) {
    const account = accounts.find(
      (account) => account.provider === 'codex' && account.id === entry.id
    );
    if (!account) continue;
    const { id, windows, ...observation } = entry;
    account.codexUsage = observation;
    if (!entry.checkedAt) continue;
    account.quotaSource = 'provider';
    account.lastCheckedAt = entry.checkedAt;
    const stale =
      entry.status === 'error' ||
      Date.parse(fetchedAt) - Date.parse(entry.checkedAt) > 10 * 60 * 1000;
    // Replace the usage window set. Never fill absent provider windows with
    // scheduler baselines or carry a prior window's percentage into a new one.
    account.windows = windows.map((window) => ({ ...window, state: stale ? 'stale' : 'active' }));
  }
  for (const entry of antigravityUsage) {
    const account = accounts.find(
      (item) => item.provider === 'antigravity' && item.id === entry.id
    );
    if (!account) continue;
    const { id, windows, ...observation } = entry;
    account.antigravityUsage = observation;
    if (entry.tierName) account.plan = entry.tierName;
    else if (entry.plan && entry.plan !== 'unknown')
      account.plan = `Gemini ${entry.plan.toUpperCase()}`;
    if (entry.status === 'error' && entry.error === 'http-401') account.blocked = true;
    if (!entry.checkedAt) continue;
    account.quotaSource = 'provider';
    account.lastCheckedAt = entry.checkedAt;
    const stale =
      entry.status === 'error' ||
      Date.parse(fetchedAt) - Date.parse(entry.checkedAt) > 10 * 60 * 1000;
    account.windows = windows.map((window) => ({
      ...window,
      state: account.blocked ? 'error' : stale ? 'stale' : 'active',
    }));
  }
  const claude = accounts.find((entry) => entry.provider === 'claude');
  if (claude && claudeUsage) {
    claude.claudeUsage = claudeUsage;
    for (const [id, kind] of [
      ['five_hour', 'five_hour'],
      ['seven_day', 'weekly'],
    ]) {
      const observed = claudeUsage.windows.find((window) => window.id === id);
      if (!observed) continue;
      const existing = claude.windows.findIndex((window) => window.kind === kind);
      const window = {
        kind,
        state: claude.blocked ? 'error' : 'active',
        usedPercent: observed.usedPercent,
        resetAt: observed.resetAt,
      };
      if (existing < 0) claude.windows.push(window);
      else claude.windows[existing] = window;
    }
  }
  const pauseFiles = new Map();
  for (const entry of accountControl?.accounts ?? []) {
    let target = accounts.find((item) => item.id === accountId(entry.id));
    if (!target && entry.provider === 'claude')
      target = accounts.find(
        (item) => item.id === 'claude-subscription' && !pauseFiles.has(item.id)
      );
    if (!target) {
      const label =
        entry.provider === 'codex'
          ? 'Codex'
          : entry.provider === 'antigravity'
            ? 'Gemini'
            : 'Claude';
      target = {
        id: accountId(entry.id),
        provider: entry.provider,
        alias: `${label} account`,
        maskedIdentity: 'Server account',
        plan: label,
        priority: 0,
        inRoster: entry.provider !== 'codex',
        blocked: false,
        windows: [],
        lastCheckedAt: null,
      };
      accounts.push(target);
    }
    target.id = accountId(entry.id);
    target.paused = entry.paused;
    target.pauseAvailable = accountControl.available;
    pauseFiles.set(target.id, entry.id);
  }
  if (proxy === 'unknown') throw new Error('Quota helper returned an unreadable status.');
  return {
    data: {
      fetchedAt,
      proxy,
      claudeTimer,
      ...(antigravityTimer !== undefined ? { antigravityTimer } : {}),
      accounts,
      codexUsageRefreshAvailable,
      claudeUsageRefreshAvailable,
      antigravityUsageRefreshAvailable,
      schedulerPlugin,
      accountControlAvailable: accountControl?.available === true,
      // Older helpers omit the planner line; keep that distinct from an unreadable block (null).
      ...(resetPlanner !== undefined ? { resetPlanner } : {}),
    },
    authFiles,
    pauseFiles,
  };
}

// Mirrors EditAccount in TailnetApp.tsx. The scheduler skips a non-Plus account that has a
// reserve but no five-hour reading. Plus accounts always need a reserve, so they are exempt,
// and an account with no observations is not known to be weekly-only.
export function isWeeklyOnly(account) {
  return (
    account.plan !== 'Plus' &&
    account.windows.length > 0 &&
    !account.windows.some((window) => window.kind === 'five_hour')
  );
}

export function parseLogin(output) {
  const code = output.match(/device code:\s*(\S+)/i)?.[1];
  const deviceUrl = output.match(/device URL:\s*(https:\/\/\S+)/i)?.[1];
  const claudeUrl = output.match(/^https:\/\/claude\.ai\/oauth\/authorize\S*$/m)?.[0];
  const antigravityUrl = output.match(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\S*$/m)?.[0];
  const savedAt = output.match(/^credential saved at: (\S+)$/m)?.[1];
  const saved = [
    ...output.matchAll(
      /^saved credential: ((codex|claude|antigravity)(?:-[A-Za-z0-9._@+-]+)?\.json)$/gm
    ),
  ];
  const savedFile = saved.length === 1 ? saved[0][1] : null;
  const provider = savedFile
    ? saved[0][2]
    : claudeUrl
      ? 'claude'
      : antigravityUrl
        ? 'antigravity'
        : code || deviceUrl
          ? 'codex'
          : null;
  const state = output.includes('state: succeeded')
    ? 'succeeded'
    : output.includes('state: failed')
      ? 'failed'
      : output.includes('state: waiting') || code || claudeUrl || antigravityUrl
        ? 'waiting'
        : 'unknown';
  return {
    state,
    ...(provider ? { provider } : {}),
    ...(savedFile ? { accountId: accountId(savedFile) } : {}),
    ...(provider === 'antigravity' && savedAt ? { savedAt } : {}),
    ...(code ? { code } : {}),
    ...(deviceUrl || claudeUrl || antigravityUrl
      ? { url: deviceUrl || claudeUrl || antigravityUrl }
      : {}),
    message:
      state === 'succeeded'
        ? 'Account saved on the server. Refresh accounts to see it.'
        : state === 'failed'
          ? 'No credential was saved. Start the sign-in again.'
          : state === 'waiting'
            ? 'Complete sign-in in your browser, then check the result.'
            : 'No sign-in result is available.',
  };
}

export function verifySavedLogin(login, accounts) {
  if (login.state !== 'succeeded') return login;
  const account =
    accounts.find((entry) => entry.id === login.accountId) ??
    (login.provider === 'claude'
      ? accounts.find((entry) => entry.id === 'claude-subscription')
      : undefined);
  const name = account?.alias || 'the account';
  const gemini = account?.antigravityUsage;
  const pendingGemini =
    login.provider === 'antigravity' &&
    (gemini?.status !== 'ok' ||
      !(Date.parse(gemini.attemptedAt) > Date.parse(login.savedAt)) ||
      !account.windows.some((window) => window.state === 'active'));
  const verification =
    !account || !account.inRoster || !account.windows.length || pendingGemini
      ? 'pending'
      : account.blocked
        ? 'auth-blocked'
        : 'scheduler-observed';
  const retrying = account?.windows.some((window) => window.state === 'RetryWait');
  return {
    ...login,
    verification,
    ...(account ? { accountId: account.id } : {}),
    ...(account ? { accountAlias: account.alias } : {}),
    message:
      verification === 'pending'
        ? `Credential saved for ${name}. Waiting for the scheduler to observe its quota. Saving a credential does not immediately confirm that the account can serve requests.`
        : verification === 'auth-blocked'
          ? `Credential saved for ${name}, but the scheduler still reports an authentication block. The sign-in was saved; connection verification is still pending. Check scheduler status again before signing in repeatedly.`
          : retrying
            ? `Credential saved for ${name}. The scheduler no longer reports an authentication block. A quota wake-up is waiting to retry; that is separate from sign-in.`
            : `Credential saved for ${name}. The scheduler has observed the account and no longer reports an authentication block.`,
  };
}

export async function verifyLoginStatus(login, readAccounts) {
  if (login.state !== 'succeeded') return login;
  try {
    return verifySavedLogin(login, await readAccounts());
  } catch {
    return {
      ...login,
      verification: 'pending',
      message:
        'Credential saved on the server. Scheduler status is temporarily unavailable, so connection verification is pending. Check scheduler status again.',
    };
  }
}
