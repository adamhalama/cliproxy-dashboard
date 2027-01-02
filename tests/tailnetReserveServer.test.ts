import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error Standalone server modules intentionally run directly in Node.
import { accountId, isWeeklyOnly, parseStatus } from '../server/status.mjs';

const proLite = 'codex-4567-buffer@example.invalid-self-serve-business-prolite.json';
const plus = 'codex-example@example.invalid-plus.json';
const weekly = '  weekly: WaitingReset, used 10%, resets 2026-10-14T05:34:59+02:00\n';
const fiveHour = '  five_hour: WaitingReset, used 0%, resets 2026-10-09T14:30:02+02:00\n';

function status(file: string, reserve: number, windows: string) {
  return `cliproxy: active
codex scheduler plugin: 0.3.1-local-reserve-pause.8

${file}
  alias: Example  priority: 0  reserve 5h: ${reserve}%  in roster: true
${windows}`;
}

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// Every helper call targets a disposable stub; no installed helper is invoked.
async function dashboard(file: string, reserve: number, windows: string) {
  const directory = await mkdtemp(join(tmpdir(), 'dashboard-reserve-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'status.txt');
  const calls = join(directory, 'calls.txt');
  const helper = join(directory, 'helper.sh');
  await writeFile(output, status(file, reserve, windows));
  await writeFile(calls, '');
  await writeFile(
    helper,
    `#!/bin/bash\nif [[ "$1" == status ]]; then cat '${output}'; else echo "$*" >> '${calls}'; fi\n`,
    { mode: 0o700 }
  );
  const previous = process.env.DASHBOARD_HELPER;
  process.env.DASHBOARD_HELPER = helper;
  // A distinct specifier loads a module instance with its own helper, cache, and rate limit.
  const module = await import(
    `../server/dashboard.mjs?reserve-test=${encodeURIComponent(directory)}`
  );
  if (previous === undefined) delete process.env.DASHBOARD_HELPER;
  else process.env.DASHBOARD_HELPER = previous;
  const server = http.createServer(module.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Host: 'localhost:8318', 'Content-Type': 'application/json' };
  const { token } = await fetch(`${base}/api/session`, { headers }).then((r) => r.json());
  return {
    load: () => fetch(`${base}/api/status`, { headers }).then((r) => r.json()),
    changeElsewhere: (next: number, nextWindows = windows) =>
      writeFile(output, status(file, next, nextWindows)),
    save: (reserveFiveHourPercent?: number, alias = 'Example') =>
      fetch(`${base}/api/accounts/priority`, {
        method: 'POST',
        headers: { ...headers, 'X-Dashboard-Token': token },
        body: JSON.stringify({ id: accountId(file), priority: 0, alias, reserveFiveHourPercent }),
      }),
    calls: () => readFile(calls, 'utf8'),
  };
}

describe('server guard for weekly-only reserves', () => {
  test('rejects a direct request to add a reserve, before saving any other change', async () => {
    const server = await dashboard(proLite, 0, weekly);
    const response = await server.save(10, 'Renamed');
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain('only weekly usage');
    expect(await server.calls()).toBe('');
  });

  test('rejects an increase to an existing reserve', async () => {
    const server = await dashboard(proLite, 10, weekly);
    expect((await server.save(11)).status).toBe(409);
    expect(await server.calls()).toBe('');
  });

  test('rejects a stale dialog lowering a reserve that was cleared elsewhere', async () => {
    const server = await dashboard(proLite, 10, weekly);
    expect((await server.load()).accounts[0].reserveFiveHourPercent).toBe(10);
    await server.changeElsewhere(0);
    expect((await server.save(5)).status).toBe(409);
    expect(await server.calls()).toBe('');
  });

  test('rejects a stale dialog opened while the account still had a five-hour window', async () => {
    const server = await dashboard(proLite, 0, fiveHour + weekly);
    expect((await server.load()).accounts[0].windows).toHaveLength(2);
    await server.changeElsewhere(0, weekly);
    expect((await server.save(10)).status).toBe(409);
    expect(await server.calls()).toBe('');
  });

  test.each([0, 5])('allows lowering a weekly-only reserve from 10 to %d', async (reserve) => {
    const server = await dashboard(proLite, 10, weekly);
    expect((await server.save(reserve)).status).toBe(200);
    expect(await server.calls()).toBe(`set-reserve ${proLite} ${reserve}\n`);
  });

  test('saves other settings without touching an existing weekly-only reserve', async () => {
    const server = await dashboard(proLite, 10, weekly);
    expect((await server.save(undefined, 'Renamed')).status).toBe(200);
    expect(await server.calls()).toBe(`set-priority ${proLite} 0 Renamed\n`);
  });

  test.each([
    ['a Plus account without a five-hour reading', plus, weekly],
    ['an account with no observations', proLite, ''],
    ['an account with a five-hour window', proLite, fiveHour + weekly],
  ])('allows a new reserve on %s', async (_name, file, windows) => {
    const server = await dashboard(file, 0, windows);
    expect((await server.save(10)).status).toBe(200);
    expect(await server.calls()).toBe(`set-reserve ${file} 10\n`);
  });

  test('recognizes Plus by the same filename suffix as the scheduler', () => {
    for (const file of [
      plus,
      'codex-example@example.invalid-PLUS.json',
      'codex-prolite@example.invalid-plus.json',
    ]) {
      const [account] = parseStatus(status(file, 0, weekly)).data.accounts;
      expect(account.plan).toBe('Plus');
      expect(account.maskedIdentity).not.toMatch(/plus/i);
      expect(isWeeklyOnly(account)).toBe(false);
    }
    const [account] = parseStatus(status(proLite, 0, weekly)).data.accounts;
    expect(account.plan).toBe('Business Pro Lite');
    expect(isWeeklyOnly(account)).toBe(true);
  });
});
