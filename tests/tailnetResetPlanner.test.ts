import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import http from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error Standalone server module.
import { parseStatus } from '../server/status.mjs';
// @ts-expect-error Standalone server module.
import { parseResetPlanner, parseResetResult } from '../server/reset-planner.mjs';
import {
  plusId,
  resetPlanner,
  resetPlannerStatus,
  teamId,
  // @ts-expect-error Synthetic fixture module runs directly in Node.
} from './fixtures/resetPlannerScenario.mjs';
import { ClaudeUsage } from '../src/features/tailnet/ClaudeUsage';
import { ResetPlan, ResetPlannerPanel } from '../src/features/tailnet/ResetPlanner';
import { ManualResetExpirations } from '../src/features/tailnet/TailnetApp';
import {
  calendarUrl,
  codexPlannedReset,
  resetUseConfirmation,
  safeLink,
} from '../src/features/tailnet/resetPlans';
import type { Account, PlannedReset } from '../src/features/tailnet/types';

const now = Date.parse('2026-12-05T12:00:00Z');
const planner = resetPlanner(now);
const parse = (value: unknown) => parseResetPlanner(JSON.stringify(value));
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('reset planner adapter', () => {
  test('keeps the allowlisted plan and drops unknown fields', () => {
    const parsed = parse({
      ...planner,
      secret: 'token',
      resets: planner.resets.map((entry: PlannedReset) => ({ ...entry, accessToken: 'secret' })),
    });
    expect(parsed).toEqual(planner);
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  test('cleans control characters and keeps non-https links for plain-text display', () => {
    const parsed = parse({
      ...planner,
      events: [{ ...planner.events[0], message: ' Used\u0007\n now ' }],
    });
    expect(parsed.events[0].message).toBe('Used now');
    expect(parsed.news[1].url).toBe('javascript:alert(1)');
    expect(safeLink(parsed.news[1].url)).toBeNull();
    expect(safeLink(parsed.news[0].url)).toBe('https://example.invalid/reset-news');
  });

  test('a malformed top-level field or reset makes the whole block unreadable', () => {
    const reset = planner.resets[0];
    for (const value of [
      null,
      [],
      { ...planner, pushConfigured: 'yes' },
      { ...planner, lastChanceHours: -1 },
      { ...planner, checkedAt: 'soon' },
      { ...planner, resets: [{ ...reset, state: 'pending' }] },
      { ...planner, resets: [{ ...reset, useTarget: '../secret' }] },
      { ...planner, resets: [{ ...reset, provider: 'claude', useTarget: 'Bad Id' }] },
      { ...planner, resets: [{ ...reset, usedPercent: 101 }] },
      { ...planner, resets: [{ ...reset, worthUsing: 1 }] },
      { ...planner, resets: [{ ...reset, label: '' }] },
      { ...planner, news: undefined },
    ])
      expect(parse(value)).toBeNull();
    expect(parseResetPlanner('not json')).toBeNull();
  });

  test('a malformed event or news item is dropped on its own', () => {
    const parsed = parse({
      ...planner,
      events: [{ ...planner.events[0], kind: 'deleted' }, ...Array(11).fill(planner.events[0])],
      news: [{ ...planner.news[0], title: '' }, ...Array(6).fill(planner.news[0])],
    });
    expect(parsed?.resets).toEqual(planner.resets);
    expect(parsed?.events).toHaveLength(10);
    expect(parsed?.events.every((entry) => entry.kind !== 'deleted')).toBe(true);
    expect(parsed?.news).toHaveLength(5);
    expect(parsed?.news.every((entry) => entry.title)).toBe(true);
  });

  test('older helpers omit the planner; an unreadable line is null', () => {
    expect('resetPlanner' in parseStatus(resetPlannerStatus(now, { planner: false })).data).toBe(
      false
    );
    expect(parseStatus(`cliproxy: active\nreset planner: {`).data.resetPlanner).toBeNull();
    expect(parseStatus(resetPlannerStatus(now)).data.resetPlanner).toEqual(planner);
  });

  test('reads only allowlisted reset results', () => {
    expect(
      parseResetResult('noise\nreset result: {"result":"reset","message":"Done.","x":1}\n')
    ).toEqual({ result: 'reset', message: 'Done.' });
    expect(parseResetResult('reset result: {"result":"redeemed","message":"Done."}')).toBeNull();
    expect(parseResetResult('reset result: {"result":"already_redeemed","message":"Used."}')).toEqual({
      result: 'already_redeemed',
      message: 'Used.',
    });
    expect(parseResetResult('reset result: {"result":"cooldown"}')).toEqual({
      result: 'cooldown',
      message: null,
    });
    expect(parseResetResult('')).toBeNull();
  });
});

type Stub = {
  planner?: 'ok' | 'absent' | 'bad';
  expired?: boolean;
  use?: 'ok' | 'fail' | 'garbage';
  calendar?: 'ok' | 'missing';
};

// Every helper call targets a disposable stub; no installed helper is invoked.
async function boundary(
  run: (tools: {
    post: (body: unknown, extra?: Record<string, string>) => Promise<Response>;
    get: (path: string, extra?: Record<string, string>) => Promise<Response>;
    calls: () => Promise<string[][]>;
    configure: (stub: Stub) => Promise<void>;
  }) => Promise<void>,
  options: { readOnly?: boolean } = {}
) {
  const directory = await mkdtemp(join(tmpdir(), 'dashboard-resets-'));
  const config = join(directory, 'config.json');
  const log = join(directory, 'calls.json');
  const helper = join(directory, 'helper.mjs');
  const fixture = new URL('./fixtures/resetPlannerScenario.mjs', import.meta.url).pathname;
  await writeFile(config, '{}');
  await writeFile(log, '[]');
  await writeFile(
    helper,
    `#!${process.execPath}\nimport fs from 'node:fs';
import { resetPlannerStatus, resetCalendar } from ${JSON.stringify(fixture)};
const stub = JSON.parse(fs.readFileSync(${JSON.stringify(config)}));
const args = process.argv.slice(2);
const calls = JSON.parse(fs.readFileSync(${JSON.stringify(log)}));
calls.push(args); fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(calls));
if (args[0] === 'status') {
  let out = resetPlannerStatus(Date.now(), { planner: stub.planner !== 'absent' });
  if (stub.planner === 'bad') out = out.replace(/^reset planner: .*$/m, 'reset planner: {}');
  if (stub.expired) out = out.replace(/"state":"waiting"/g, '"state":"expired"');
  process.stdout.write(out);
} else if (args[0] === 'use-reset') {
  if (stub.use === 'fail') process.exit(2);
  console.log(stub.use === 'garbage' ? 'done' : 'reset result: ' + JSON.stringify({ result: 'reset', message: 'Reset used.' }));
} else if (args[0] === 'reset-calendar') {
  if (stub.calendar === 'missing') process.exit(1);
  process.stdout.write(resetCalendar(Date.now()));
} else process.exit(1);
`,
    { mode: 0o700 }
  );
  const previous = {
    helper: process.env.DASHBOARD_HELPER,
    readOnly: process.env.DASHBOARD_READ_ONLY,
  };
  process.env.DASHBOARD_HELPER = helper;
  process.env.DASHBOARD_READ_ONLY = options.readOnly ? '1' : '0';
  const module = await import(
    `../server/dashboard.mjs?reset-test=${encodeURIComponent(directory)}`
  );
  if (previous.helper === undefined) delete process.env.DASHBOARD_HELPER;
  else process.env.DASHBOARD_HELPER = previous.helper;
  if (previous.readOnly === undefined) delete process.env.DASHBOARD_READ_ONLY;
  else process.env.DASHBOARD_READ_ONLY = previous.readOnly;
  const server = http.createServer(module.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No listener');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { Host: 'localhost:8318', 'Content-Type': 'application/json' };
    const session = await fetch(`${base}/api/session`, { headers }).then((r) => r.json());
    await run({
      post: (body, extra = {}) =>
        fetch(`${base}/api/resets/use`, {
          method: 'POST',
          headers: { ...headers, 'X-Dashboard-Token': session.token, ...extra },
          body: JSON.stringify(body),
        }),
      get: (path, extra = {}) => fetch(`${base}${path}`, { headers: { ...headers, ...extra } }),
      calls: async () => JSON.parse(await readFile(log, 'utf8')),
      configure: (stub) => writeFile(config, JSON.stringify(stub)),
    });
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
}

const used = async (calls: () => Promise<string[][]>) =>
  (await calls()).filter((args) => args[0] === 'use-reset');

describe('reset use endpoint', () => {
  test('uses a planned Codex reset and returns the provider answer with fresh status', async () =>
    boundary(async ({ post, calls }) => {
      const response = await post({ provider: 'codex', target: plusId });
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result.result).toBe('reset');
      expect(result.message).toBe('Reset used.');
      expect(result.status.resetPlanner.resets).toHaveLength(5);
      expect(await used(calls)).toEqual([['use-reset', 'codex', plusId]]);
    }));

  test('uses a Claude grant by id', async () =>
    boundary(async ({ post, calls }) => {
      expect((await post({ provider: 'claude', target: 'full_reset' })).status).toBe(200);
      expect(await used(calls)).toEqual([['use-reset', 'claude', 'full_reset']]);
    }));

  // Each action claims the mutation slot for a few seconds, so every case gets its own server.
  for (const body of [
    { provider: 'gemini', target: plusId },
    { provider: 'codex', target: 'full_reset' },
    { provider: 'codex', target: plusId.toUpperCase() },
    { provider: 'claude', target: '--force' + 'x'.repeat(40) },
    { provider: 'claude', target: 7 },
    { provider: 'claude' },
  ])
    test(`rejects ${JSON.stringify(body)} before reaching the helper`, async () =>
      boundary(async ({ post, calls }) => {
        expect((await post(body)).status).toBe(400);
        expect(await used(calls)).toEqual([]);
      }));

  for (const [name, body] of [
    ['an unknown account', { provider: 'codex', target: 'a'.repeat(20) }],
    ['a used grant', { provider: 'claude', target: 'fable_reset' }],
    ['a grant without a plan', { provider: 'claude', target: 'unknown_scope' }],
  ] as const)
    test(`refuses ${name}`, async () =>
      boundary(async ({ post, calls }) => {
        expect((await post(body)).status).toBe(409);
        expect(await used(calls)).toEqual([]);
      }));

  test('refuses an expired reset', async () =>
    boundary(async ({ post, calls, configure }) => {
      await configure({ expired: true });
      expect((await post({ provider: 'codex', target: plusId })).status).toBe(409);
      expect(await used(calls)).toEqual([]);
    }));

  test('a failed entry can still be used', async () =>
    boundary(async ({ post }) => {
      expect((await post({ provider: 'codex', target: teamId })).status).toBe(200);
    }));

  for (const planner of ['absent', 'bad'] as const)
    test(`answers 409 when the planner is ${planner}`, async () =>
      boundary(async ({ post, calls, configure }) => {
        await configure({ planner });
        expect((await post({ provider: 'codex', target: plusId })).status).toBe(409);
        expect(await used(calls)).toEqual([]);
      }));

  test('reports a helper failure as 503', async () =>
    boundary(async ({ post, configure }) => {
      await configure({ use: 'fail' });
      const response = await post({ provider: 'codex', target: plusId });
      expect(response.status).toBe(503);
      expect((await response.json()).error).toContain('quota helper');
    }));

  test('reports an unreadable helper answer as 503', async () =>
    boundary(async ({ post, configure }) => {
      await configure({ use: 'garbage' });
      const response = await post({ provider: 'codex', target: plusId });
      expect(response.status).toBe(503);
      expect((await response.json()).error).toContain('no reset result');
    }));

  test('requires the session token and same origin', async () =>
    boundary(async ({ post, calls }) => {
      expect(
        (await post({ provider: 'codex', target: plusId }, { 'X-Dashboard-Token': 'wrong' })).status
      ).toBe(403);
      expect(
        (await post({ provider: 'codex', target: plusId }, { Origin: 'http://attacker.invalid' }))
          .status
      ).toBe(403);
      expect(await used(calls)).toEqual([]);
    }));

  test('a read-only preview refuses to use resets', async () =>
    boundary(
      async ({ post, calls }) => {
        const response = await post({ provider: 'codex', target: plusId });
        expect(response.status).toBe(403);
        expect((await response.json()).error).toContain('read-only');
        expect(await used(calls)).toEqual([]);
      },
      { readOnly: true }
    ));
});

describe('reset calendar feed', () => {
  const calendarCalls = async (calls: () => Promise<string[][]>) =>
    (await calls()).filter((args) => args[0] === 'reset-calendar').length;

  test('serves the helper calendar without a token and caches it', async () =>
    boundary(async ({ get, calls }) => {
      const response = await get('/resets.ics');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
      expect(await response.text()).toStartWith('BEGIN:VCALENDAR');
      expect((await get('/resets.ics')).status).toBe(200);
      expect(await calendarCalls(calls)).toBe(1);
    }));

  test('answers 404 when no calendar exists yet', async () =>
    boundary(async ({ get, configure }) => {
      await configure({ calendar: 'missing' });
      const response = await get('/resets.ics');
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toStartWith('text/plain');
    }));

  test('answers 409 for helpers without a planner', async () =>
    boundary(async ({ get, calls, configure }) => {
      await configure({ planner: 'absent' });
      expect((await get('/resets.ics')).status).toBe(409);
      expect(await calendarCalls(calls)).toBe(0);
    }));

  test('still enforces the configured host', async () =>
    boundary(async ({ get }) => {
      expect((await get('/resets.ics', { Host: 'attacker.invalid' })).status).toBe(403);
    }));
});

const status = parseStatus(resetPlannerStatus(now), new Date(now).toISOString()).data;
const codex = status.accounts.find((account: Account) => account.id === plusId) as Account;
const team = status.accounts.find((account: Account) => account.id === teamId) as Account;
const claude = status.accounts.find((account: Account) => account.provider === 'claude') as Account;
const control = { readOnly: false, pending: null, onUse() {} };

describe('reset planner UI', () => {
  test('Codex expiry groups show auto-use time, note, and a Use now button', () => {
    const html = renderToStaticMarkup(
      createElement(ManualResetExpirations, {
        account: codex,
        now,
        countdown: false,
        onToggle() {},
        planner,
        control,
      })
    );
    expect(text(html)).toContain('Used automatically from');
    expect(text(html)).toContain('if still unused');
    expect(text(html)).toContain('Usage is below 20%, so a Codex reset would not apply yet.');
    expect(html.match(/Use now/g)).toHaveLength(2);
  });

  test('read-only previews and unplanned resets show no button', () => {
    const readOnly = renderToStaticMarkup(
      createElement(ManualResetExpirations, {
        account: codex,
        now,
        countdown: false,
        onToggle() {},
        planner,
        control: { ...control, readOnly: true },
      })
    );
    expect(readOnly).not.toContain('Use now');
    expect(readOnly).toContain('Used automatically from');
    const unplanned = renderToStaticMarkup(
      createElement(ManualResetExpirations, {
        account: codex,
        now,
        countdown: false,
        onToggle() {},
        control,
      })
    );
    expect(unplanned).not.toContain('Use now');
    expect(unplanned).not.toContain('Used automatically');
  });

  test('a failed reset keeps its button and shows a badge', () => {
    const html = renderToStaticMarkup(
      createElement(ManualResetExpirations, {
        account: team,
        now,
        countdown: false,
        onToggle() {},
        planner,
        control,
      })
    );
    expect(text(html)).toContain('Failed');
    expect(html).toContain('Use now');
  });

  test('Claude grants show their plan; used grants show a badge without a button', () => {
    const html = renderToStaticMarkup(
      createElement(ClaudeUsage, { account: claude, now, planner, control })
    );
    expect(html.match(/Use now/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Use Full reset now"');
    const fable = html.slice(html.indexOf('Fable reset'));
    expect(text(fable)).toContain('Used');
    const plain = renderToStaticMarkup(createElement(ClaudeUsage, { account: claude, now }));
    expect(plain).not.toContain('Use now');
    expect(plain).toContain('Read-only. Viewing never uses a reset.');
  });

  test('a pending use disables every button and labels the busy one', () => {
    const entry = codexPlannedReset(planner, plusId, Date.parse(planner.resets[0].expiresAt))!;
    const html = renderToStaticMarkup(
      createElement(ResetPlan, {
        entry,
        label: 'Plus',
        control: { ...control, pending: `codex:${plusId}` },
      })
    );
    expect(html).toContain('Using…');
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  test('confirmation text explains when a reset applies', () => {
    expect(resetUseConfirmation(planner.resets[0])).toBe(
      'Use one banked reset on Plus now? Codex resets only apply when a limit is more than 20% used; otherwise nothing is used.'
    );
    expect(resetUseConfirmation(planner.resets[3])).toBe(
      'Use this Claude reset now? It clears only the limits listed for it above. At low usage most of its value is wasted.'
    );
  });

  test('the planner section links the calendar and renders untrusted text as text', () => {
    const html = renderToStaticMarkup(
      createElement(ResetPlannerPanel, {
        planner,
        dashboardUrl: 'http://t450.example.invalid:8318',
      })
    );
    expect(html).not.toContain('webcal:');
    expect(text(html)).toContain('http://t450.example.invalid:8318/resets.ics');
    expect(html).toContain('href="http://t450.example.invalid:8318/resets.ics"');
    expect(text(html)).toContain('Copy URL');
    expect(text(html)).toContain('New Calendar Subscription');
    expect(html).toContain('download="resets.ics"');
    expect(text(html)).toContain('Phone push configured');
    expect(html).toContain('href="https://example.invalid/reset-news"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
  });

  test('the planner section limits events and news to five', () => {
    const many = {
      ...planner,
      events: Array(10).fill(planner.events[0]),
    };
    const html = renderToStaticMarkup(
      createElement(ResetPlannerPanel, { planner: many, dashboardUrl: 'http://host:1' })
    );
    expect(html.match(/banked reset used automatically/g)).toHaveLength(5);
    expect(
      renderToStaticMarkup(
        createElement(ResetPlannerPanel, { planner: null, dashboardUrl: 'http://host:1' })
      )
    ).toContain('missing or unreadable');
  });

  test('calendar links follow the dashboard host', () => {
    expect(calendarUrl('http://host.example.invalid:8324/#quota')).toBe(
      'http://host.example.invalid:8324/resets.ics'
    );
    expect(calendarUrl('not a url')).toBeNull();
  });
});
