// Synthetic quota helper answers for the reset planner. No real account, credential, or provider
// data. Timestamps are relative to `now`. Used by tests and by tests/fixtures/reset-planner-helper.sh
// for browser checks; `use-reset` only prints a synthetic answer and changes nothing.
import { createHash } from 'node:crypto';
import { claudeResetStatus } from './claudeResetScenarios.mjs';

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const iso = (now, offset) => new Date(now + offset).toISOString();
const id = (file) => createHash('sha256').update(file).digest('hex').slice(0, 20);

export const plusFile = 'codex-synthetic-plus@example.invalid-plus.json';
export const teamFile = 'codex-synthetic-team@example.invalid-team.json';
export const plusId = id(plusFile);
export const teamId = id(teamFile);

export function resetPlanner(now = Date.now()) {
  return {
    checkedAt: iso(now, -2 * 60 * 1000),
    lastChanceHours: 2,
    pushConfigured: true,
    calendarAvailable: true,
    resets: [
      {
        provider: 'codex',
        useTarget: plusId,
        label: 'Plus',
        expiresAt: iso(now, 2 * day),
        autoUseFrom: iso(now, 2 * day - 2 * hour),
        usedPercent: 17,
        worthUsing: false,
        state: 'waiting',
        note: 'Usage is below 20%, so a Codex reset would not apply yet.',
      },
      {
        provider: 'codex',
        useTarget: plusId,
        label: 'Plus',
        expiresAt: iso(now, 9 * day),
        autoUseFrom: iso(now, 9 * day - 2 * hour),
        usedPercent: 17,
        worthUsing: false,
        state: 'waiting',
        note: null,
      },
      {
        provider: 'codex',
        useTarget: teamId,
        label: 'Team',
        expiresAt: iso(now, hour),
        autoUseFrom: iso(now, -hour),
        usedPercent: 64,
        worthUsing: true,
        state: 'failed',
        note: 'The last automatic use failed; it will be retried.',
      },
      {
        provider: 'claude',
        useTarget: 'full_reset',
        label: 'Claude',
        expiresAt: iso(now, 15 * day),
        autoUseFrom: iso(now, 15 * day - 2 * hour),
        usedPercent: 100,
        worthUsing: true,
        state: 'due',
        note: null,
      },
      {
        provider: 'claude',
        useTarget: 'fable_reset',
        label: 'Claude',
        expiresAt: iso(now, -day),
        autoUseFrom: iso(now, -day - 2 * hour),
        usedPercent: 100,
        worthUsing: false,
        state: 'used',
        note: null,
      },
    ],
    events: [
      {
        at: iso(now, -3 * hour),
        provider: 'codex',
        kind: 'used',
        message: 'Codex Team: banked reset used automatically.',
      },
      {
        at: iso(now, -day),
        provider: 'claude',
        kind: 'new-reset',
        message: 'Claude: a new limit reset is available.',
      },
      {
        at: iso(now, -2 * day),
        provider: 'codex',
        kind: 'global-reset',
        message: 'Codex limits were reset for everyone <b>early</b>.',
      },
    ],
    news: [
      {
        provider: 'codex',
        publishedAt: iso(now, -day),
        title: 'Tomorrow, we reset again',
        url: 'https://example.invalid/reset-news',
      },
      {
        provider: 'claude',
        publishedAt: iso(now, -3 * day),
        title: 'Plain-text item <script>alert(1)</script>',
        url: 'javascript:alert(1)',
      },
    ],
  };
}

/** The helper's `status` output: two Codex accounts with credits, Claude grants, and the plan. */
export function resetPlannerStatus(now = Date.now(), { planner = true } = {}) {
  const codexUsage = {
    accounts: [
      {
        id: plusId,
        status: 'ok',
        checkedAt: iso(now, -2 * 60 * 1000),
        windows: [
          { kind: 'five_hour', usedPercent: 12, resetAt: iso(now, 3 * hour) },
          { kind: 'weekly', usedPercent: 17, resetAt: iso(now, 4 * day) },
        ],
        manualResets: {
          availableCount: 2,
          applicableAvailableCount: 0,
          credits: [{ expiresAt: iso(now, 2 * day) }, { expiresAt: iso(now, 9 * day) }],
        },
      },
      {
        id: teamId,
        status: 'ok',
        checkedAt: iso(now, -2 * 60 * 1000),
        windows: [
          { kind: 'five_hour', usedPercent: 64, resetAt: iso(now, 2 * hour) },
          { kind: 'weekly', usedPercent: 40, resetAt: iso(now, 5 * day) },
        ],
        manualResets: {
          availableCount: 1,
          applicableAvailableCount: 1,
          credits: [{ expiresAt: iso(now, hour) }],
        },
      },
    ],
  };
  const claude = claudeResetStatus('mixed', now).replace(/^cliproxy: .*\n/, '');
  return [
    'cliproxy: active',
    'codex usage collector: available',
    'claude usage collector: available',
    plusFile,
    '  alias: Plus  priority: 100  in roster: true',
    teamFile,
    '  alias: Team  priority: 100  in roster: true',
    `codex usage: ${JSON.stringify(codexUsage)}`,
    ...(planner ? [`reset planner: ${JSON.stringify(resetPlanner(now))}`] : []),
    claude,
  ].join('\n');
}

export function resetCalendar(now = Date.now()) {
  const stamp = (offset) => iso(now, offset).replace(/[-:]/g, '').replace(/\.\d+/, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//synthetic//reset planner//EN',
    'BEGIN:VEVENT',
    'UID:synthetic-plus-reset',
    `DTSTAMP:${stamp(0)}`,
    `DTSTART:${stamp(2 * day - 2 * hour)}`,
    `DTEND:${stamp(2 * day)}`,
    'SUMMARY:Codex Plus reset used automatically if still unused',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, provider, target] = process.argv.slice(2);
  if (command === 'status') process.stdout.write(resetPlannerStatus());
  else if (command === 'reset-calendar') process.stdout.write(resetCalendar());
  else if (command === 'use-reset')
    process.stdout.write(
      `reset result: ${JSON.stringify({
        result: provider === 'codex' ? 'not_limited' : 'reset',
        message: `Synthetic answer for ${provider} ${target}; nothing was used.`,
      })}\n`
    );
  else {
    process.stderr.write('synthetic helper: unsupported action\n');
    process.exit(1);
  }
}
