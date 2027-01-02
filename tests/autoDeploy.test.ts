import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dashboard-deploy-test-'));
  temporary.push(root);
  const bin = join(root, 'bin');
  const state = join(root, 'state/cliproxy-dashboard-deploy');
  const config = join(root, 'config');
  const source = join(root, 'source');
  const unit = join(config, 'systemd/user/cliproxy-dashboard.service');
  for (const path of [
    bin,
    join(state, 'source.git'),
    join(source, 'deploy'),
    join(source, '.runtime'),
    join(config, 'systemd/user'),
  ]) {
    mkdirSync(path, { recursive: true });
  }
  writeFileSync(unit, 'previous service\n');
  writeFileSync(join(source, '.runtime/dashboard.html'), '<html>new release</html>');
  writeFileSync(
    join(source, 'deploy/install-user-service.sh'),
    `#!/bin/bash
echo 'replacement service' > "$XDG_CONFIG_HOME/systemd/user/cliproxy-dashboard.service"
systemctl --user restart cliproxy-dashboard.service
`
  );
  execFileSync('tar', ['-cf', join(root, 'source.tar'), '-C', source, '.']);
  const executable = (name: string, script: string) =>
    writeFileSync(join(bin, name), `#!/bin/bash\nset -eu\n${script}\n`, { mode: 0o700 });
  executable(
    'git',
    `case "$2" in
fetch) exit 0 ;;
rev-parse) echo abc123 ;;
archive) cat "$FIXTURE/source.tar" ;;
*) exit 2 ;;
esac`
  );
  executable(
    'bun',
    `echo "$*" >> "$FIXTURE/build.log"
if [[ "$*" == "$FAIL_AT" ]]; then exit 42; fi`
  );
  executable(
    'systemctl',
    `echo "$*" >> "$FIXTURE/systemctl.log"
case "$*" in
'--user show'*) echo "$ACTIVE_STATE" ;;
"$FAIL_SYSTEMCTL") exit 1 ;;
esac`
  );
  // Signal the deployment script itself right after it records the revision.
  executable(
    'mv',
    `/bin/mv "$@"
if [[ "$SIGNAL_AT" == record ]]; then kill -TERM "$PPID"; fi`
  );
  executable('sleep', 'exit 0');
  executable(
    'curl',
    `if [[ "$SIGNAL_AT" == health ]]; then kill -TERM "$PPID"; fi
[[ "$FAIL_HEALTH" == 0 ]] || exit 22
for url; do :; done
case "$url" in
*/api/health) echo '{"status":"ok"}' ;;
*) cat "$FIXTURE/source/.runtime/dashboard.html" ;;
esac`
  );
  const run = (extra: Record<string, string> = {}) =>
    spawnSync('/bin/bash', [resolve('deploy/auto-deploy.sh')], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        XDG_STATE_HOME: join(root, 'state'),
        XDG_CONFIG_HOME: config,
        FIXTURE: root,
        FAIL_AT: '',
        FAIL_HEALTH: '0',
        FAIL_SYSTEMCTL: 'none',
        ACTIVE_STATE: 'active',
        SIGNAL_AT: '',
        ...extra,
      },
      encoding: 'utf8',
    });
  return { root, state, unit, run };
}

test('automatic deployment verifies before switching and skips the deployed revision', () => {
  const f = fixture();
  expect(f.run().status).toBe(0);
  expect(readdirSync(join(f.state, 'releases'))).toHaveLength(1);
  expect(readFileSync(join(f.root, 'build.log'), 'utf8')).toBe(
    'install --frozen-lockfile\nrun verify\nrun build:tailnet\n'
  );
  expect(readFileSync(join(f.state, 'deployed-revision'), 'utf8')).toBe('abc123\n');
  expect(readFileSync(f.unit, 'utf8')).toBe('replacement service\n');
  expect(f.run().status).toBe(0);
  expect(readFileSync(join(f.root, 'build.log'), 'utf8').split('\n')).toHaveLength(4);
});

test.each(['install --frozen-lockfile', 'run verify', 'run build:tailnet'])(
  'a failed %s removes only the incomplete release without touching the service',
  (stage) => {
    const f = fixture();
    const releases = join(f.state, 'releases');
    const active = join(releases, 'previous.123456');
    mkdirSync(active, { recursive: true });
    writeFileSync(join(active, 'dashboard.html'), 'running');
    writeFileSync(join(f.state, 'deployed-revision'), 'previous\n');

    expect(f.run({ FAIL_AT: stage }).status).toBe(42);
    expect(readdirSync(releases)).toEqual(['previous.123456']);
    expect(readFileSync(join(active, 'dashboard.html'), 'utf8')).toBe('running');
    expect(readFileSync(f.unit, 'utf8')).toBe('previous service\n');
    expect(readFileSync(join(f.state, 'deployed-revision'), 'utf8')).toBe('previous\n');
    expect(() => readFileSync(join(f.root, 'systemctl.log'))).toThrow();
  }
);

test('a failed health check restores and restarts the previous service', () => {
  const f = fixture();
  expect(f.run({ FAIL_HEALTH: '1' }).status).not.toBe(0);
  expect(readdirSync(join(f.state, 'releases'))).toEqual([]);
  expect(readFileSync(f.unit, 'utf8')).toBe('previous service\n');
  expect(() => readFileSync(join(f.state, 'deployed-revision'))).toThrow();
  expect(readFileSync(join(f.root, 'systemctl.log'), 'utf8')).toContain(
    '--user daemon-reload\n--user restart cliproxy-dashboard.service'
  );
});

test('a failed restart of the previous service keeps the release it may still use', () => {
  const f = fixture();
  const restart = '--user restart cliproxy-dashboard.service';
  const result = f.run({ FAIL_SYSTEMCTL: restart });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('Rollback could not be confirmed');
  expect(readdirSync(join(f.state, 'releases'))).toHaveLength(1);
  expect(readFileSync(f.unit, 'utf8')).toBe('previous service\n');
});

describe('a failed first install', () => {
  const stop = '--user stop cliproxy-dashboard.service';
  const firstInstall = (extra: Record<string, string>) => {
    const f = fixture();
    rmSync(f.unit);
    const result = f.run({ FAIL_HEALTH: '1', ...extra });
    expect(result.status).not.toBe(0);
    expect(existsSync(join(f.state, 'deployed-revision'))).toBe(false);
    expect(readFileSync(join(f.root, 'systemctl.log'), 'utf8')).toContain(stop);
    return { ...f, result, releases: readdirSync(join(f.state, 'releases')) };
  };

  test('removes the unit and release once the service has stopped', () => {
    const f = firstInstall({});
    expect(f.releases).toEqual([]);
    expect(existsSync(f.unit)).toBe(false);
  });

  // An empty state is what an unreachable service manager reports.
  test.each(['active', 'deactivating', ''])(
    'keeps the unit and release when stopping fails and the state is "%s"',
    (state) => {
      const f = firstInstall({ FAIL_SYSTEMCTL: stop, ACTIVE_STATE: state });
      expect(f.result.stderr).toContain('Rollback could not be confirmed');
      expect(f.releases).toHaveLength(1);
      expect(existsSync(join(f.state, 'releases', f.releases[0], '.runtime/dashboard.html'))).toBe(
        true
      );
      expect(readFileSync(f.unit, 'utf8')).toBe('replacement service\n');
    }
  );

  test('cleans up when stopping fails because the service never ran', () => {
    const f = firstInstall({ FAIL_SYSTEMCTL: stop, ACTIVE_STATE: 'inactive' });
    expect(f.releases).toEqual([]);
    expect(existsSync(f.unit)).toBe(false);
  });
});

test('a signal after the revision is recorded keeps the deployed release', () => {
  const f = fixture();
  expect(f.run({ SIGNAL_AT: 'record' }).status).toBe(0);
  expect(readFileSync(join(f.state, 'deployed-revision'), 'utf8')).toBe('abc123\n');
  expect(readdirSync(join(f.state, 'releases'))).toHaveLength(1);
  expect(readFileSync(f.unit, 'utf8')).toBe('replacement service\n');
});

test('a signal before the revision is recorded rolls back', () => {
  const f = fixture();
  expect(f.run({ SIGNAL_AT: 'health' }).status).not.toBe(0);
  expect(existsSync(join(f.state, 'deployed-revision'))).toBe(false);
  expect(readdirSync(join(f.state, 'releases'))).toEqual([]);
  expect(readFileSync(f.unit, 'utf8')).toBe('previous service\n');
});
