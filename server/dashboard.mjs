import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isWeeklyOnly, parseStatus, parseLogin, verifyLoginStatus } from './status.mjs';
import { proxyApi } from './api-bridge.mjs';
import { RESET_TARGET, parseResetResult } from './reset-planner.mjs';

const execute = promisify(execFile);
const port = Number(process.env.DASHBOARD_PORT || 8318);
const tailnetIp = process.env.DASHBOARD_TAILNET_IP || '100.89.229.100';
const tailnetHost = process.env.DASHBOARD_TAILNET_HOST || 't450-server.tail8f1c78.ts.net';
const ownerLogin = process.env.DASHBOARD_OWNER || 'adamhalama@github';
const helperPath = process.env.DASHBOARD_HELPER || '/usr/local/sbin/cliproxy-quota';
// A preview instance reads live status but must never change accounts or the proxy.
const readOnly = process.env.DASHBOARD_READ_ONLY === '1';
const token = randomBytes(32).toString('hex');
const dist =
  process.env.DASHBOARD_HTML || fileURLToPath(new URL('../dist/index.html', import.meta.url));
const allowedHosts = new Set([
  `${tailnetHost}:${port}`,
  `${tailnetIp}:${port}`,
  `127.0.0.1:${port}`,
  `localhost:${port}`,
]);
const peers = new Map();
let snapshot;
let pendingSnapshot;
let mutationActive = false;
let nextMutationAt = 0;
let calendarCache = null;

async function helper(...args) {
  try {
    const command = helperPath === '/usr/local/sbin/cliproxy-quota' ? '/usr/bin/sudo' : helperPath;
    const commandArgs = command === '/usr/bin/sudo' ? ['-n', helperPath, ...args] : args;
    const { stdout } = await execute(command, commandArgs, {
      timeout: 65000,
      maxBuffer: 512 * 1024,
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    });
    return stdout;
  } catch {
    throw new Error(
      'The server quota helper could not complete this action. Check account status and try again.'
    );
  }
}

async function getStatus(force = false) {
  if (force) {
    if (pendingSnapshot) await pendingSnapshot.catch(() => {});
    snapshot = null;
  }
  if (snapshot && Date.now() - snapshot.at < 5000) return snapshot;
  if (!pendingSnapshot)
    pendingSnapshot = helper('status')
      .then((output) => {
        const parsed = parseStatus(output);
        snapshot = { ...parsed, at: Date.now() };
        return snapshot;
      })
      .finally(() => {
        pendingSnapshot = null;
      });
  return pendingSnapshot;
}

function dashboardStatus(data) {
  return {
    ...data,
    readOnly,
    gatewayUrl: `http://${tailnetHost}:${port}`,
    dashboardUrl: `http://${tailnetHost}:${port}`,
    source:
      'Codex, Claude, and Gemini (Antigravity) usage come from provider quota checks when available; scheduler activation baselines are not usage readings. All providers are checked every five minutes. Refresh snapshot reads saved observations, not provider APIs.',
    policy: {
      mode: 'Fill first',
      description:
        'Codex prefers higher-priority accounts, ordered within the same priority by earliest weekly reset. The saved policy uses Plus and Team at priority 100, with the weekly-only Pro Lite seat at priority 0 as overflow. An account with a five-hour reserve stops serving once only that share of its five-hour window is left, until the window resets. See account rows for current settings. Paused and auth-blocked accounts are unavailable.',
      resetProbing: true,
    },
  };
}

function respond(res, code, value) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function respondText(res, code, value, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type });
  res.end(value);
}

// Calendar apps subscribe without the dashboard token; the host and owner checks still apply.
async function resetCalendar(res) {
  if (!calendarCache || Date.now() - calendarCache.at >= 60000) {
    if ((await getStatus()).data.resetPlanner === undefined)
      return respondText(res, 409, 'This server does not provide a reset calendar.\n');
    let body;
    try {
      body = await helper('reset-calendar');
    } catch {
      return respondText(res, 404, 'No reset calendar is available yet.\n');
    }
    if (!body.startsWith('BEGIN:VCALENDAR'))
      return respondText(res, 404, 'No reset calendar is available yet.\n');
    calendarCache = { at: Date.now(), body };
  }
  return respondText(res, 200, calendarCache.body, 'text/calendar; charset=utf-8');
}

async function trustedPeer(address) {
  // Loopback supports the shared browser and local acceptance checks. Never trust forwarded headers.
  if (address === '127.0.0.1' || address === '::1') return true;
  const cached = peers.get(address);
  if (cached && cached.until > Date.now()) return cached.allowed;
  try {
    const { stdout } = await execute('/usr/bin/tailscale', ['whois', '--json', address], {
      timeout: 3000,
      maxBuffer: 128 * 1024,
    });
    const peer = JSON.parse(stdout);
    const allowed = peer.UserProfile?.LoginName === ownerLogin;
    peers.set(address, { allowed, until: Date.now() + 30000 });
    return allowed;
  } catch {
    return false;
  }
}

async function jsonBody(req) {
  if (req.headers['content-type'] !== 'application/json')
    throw new Error('Expected a JSON request.');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (Buffer.byteLength(data) > 8192) throw new Error('Request is too large.');
  }
  const value = JSON.parse(data);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object.');
  return value;
}

function validToken(value) {
  if (typeof value !== 'string') return false;
  const given = Buffer.from(value);
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );
  if (!allowedHosts.has(req.headers.host))
    return respond(res, 403, {
      error: 'This dashboard is available only at its configured tailnet address.',
    });
  if (!(await trustedPeer(req.socket.remoteAddress)))
    return respond(res, 403, { error: 'Connect using the dashboard owner’s Tailscale account.' });
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/v1beta/')) {
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
      return respond(res, 403, { error: 'Cross-origin API requests are blocked.' });
    }
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      return respond(res, 405, { error: 'Method not allowed.' });
    }
    return proxyApi(req, res);
  }
  if (req.method === 'GET') {
    try {
      if (url.pathname === '/resets.ics') return await resetCalendar(res);
      if (url.pathname === '/api/session') return respond(res, 200, { token });
      if (url.pathname === '/api/health') return respond(res, 200, { status: 'ok' });
      if (url.pathname === '/api/status') {
        const { data } = await getStatus();
        return respond(res, 200, dashboardStatus(data));
      }
      if (url.pathname === '/api/login/status') {
        const login = parseLogin(await helper('login-status'));
        const result = await verifyLoginStatus(
          login,
          async () => (await getStatus(true)).data.accounts
        );
        return respond(res, 200, result);
      }
      if (url.pathname.startsWith('/api/'))
        return respond(res, 404, { error: 'Unknown dashboard endpoint.' });
      if (!['/', '/management.html', '/index.html'].includes(url.pathname))
        return respond(res, 404, { error: 'Page not found.' });
      const page = await readFile(dist);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page);
    } catch (error) {
      return respond(res, 503, { error: error.message });
    }
  }
  if (req.method !== 'POST') return respond(res, 405, { error: 'Method not allowed.' });
  if (readOnly)
    return respond(res, 403, {
      error: 'This preview is read-only. Make changes in the main dashboard.',
    });
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)
    return respond(res, 403, { error: 'Cross-origin actions are blocked.' });
  if (!validToken(req.headers['x-dashboard-token']))
    return respond(res, 403, { error: 'Reload the dashboard before saving changes.' });
  let body;
  try {
    body = await jsonBody(req);
  } catch {
    return respond(res, 400, { error: 'Invalid or oversized JSON request.' });
  }
  // Claim the mutation slot after reading the body, with no await between check and claim.
  if (mutationActive || Date.now() < nextMutationAt)
    return respond(res, 429, {
      error: 'Another action is in progress. Wait a few seconds and try again.',
    });
  mutationActive = true;
  nextMutationAt = Date.now() + 3000;
  try {
    if (url.pathname === '/api/quota/refresh') {
      if (!['all', 'codex', 'claude', 'antigravity'].includes(body.provider))
        return respond(res, 400, { error: 'Choose all, Codex, Claude, or Gemini usage.' });
      const { data } = await getStatus();
      const providers = ['codex', 'claude', 'antigravity'].filter(
        (provider) =>
          (body.provider === 'all' || body.provider === provider) &&
          data.accounts.some((account) => account.provider === provider)
      );
      const refreshErrors = [];
      for (const provider of providers) {
        const name =
          provider === 'codex' ? 'Codex' : provider === 'antigravity' ? 'Gemini' : 'Claude';
        if (!data[`${provider}UsageRefreshAvailable`]) {
          refreshErrors.push(`${name} usage collector is unavailable.`);
          continue;
        }
        try {
          await helper(`${provider}-usage-refresh`);
        } catch {
          refreshErrors.push(`${name} usage could not be refreshed. Saved observations are shown.`);
        }
      }
      const updated = (await getStatus(true)).data;
      if (
        providers.includes('codex') &&
        updated.accounts.some(
          (account) => account.provider === 'codex' && account.codexUsage?.status === 'error'
        ) &&
        !refreshErrors.some((error) => error.startsWith('Codex'))
      )
        refreshErrors.push(
          'Some Codex accounts could not be refreshed. Saved observations are shown.'
        );
      if (
        providers.includes('antigravity') &&
        updated.accounts.some(
          (account) =>
            account.provider === 'antigravity' && account.antigravityUsage?.status === 'error'
        ) &&
        !refreshErrors.some((error) => error.startsWith('Gemini'))
      )
        refreshErrors.push(
          'Some Gemini accounts could not be refreshed. Saved observations are shown.'
        );
      return respond(res, 200, { ...dashboardStatus(updated), refreshErrors });
    }
    if (url.pathname === '/api/quota/codex/refresh') {
      if (!(await getStatus()).data.codexUsageRefreshAvailable)
        return respond(res, 409, {
          error: 'Install the Codex usage collector before refreshing provider quota.',
        });
      await helper('codex-usage-refresh');
      return respond(res, 200, dashboardStatus((await getStatus(true)).data));
    }
    if (url.pathname === '/api/quota/claude/refresh') {
      if (!(await getStatus()).data.claudeUsageRefreshAvailable)
        return respond(res, 409, {
          error: 'Install the Claude usage collector before refreshing provider quota.',
        });
      await helper('claude-usage-refresh');
      return respond(res, 200, dashboardStatus((await getStatus(true)).data));
    }
    if (url.pathname === '/api/accounts/paused') {
      if (typeof body.id !== 'string' || typeof body.paused !== 'boolean')
        return respond(res, 400, { error: 'Choose an account and a boolean paused value.' });
      // Re-read immediately before writing: account membership and helper capabilities can change.
      const status = await getStatus(true);
      if (!status.data.accountControlAvailable)
        return respond(res, 409, { error: 'Account pause is unavailable on this server.' });
      const filename = status.pauseFiles.get(body.id);
      const account = status.data.accounts.find((entry) => entry.id === body.id);
      if (!filename || !account?.pauseAvailable)
        return respond(res, 409, {
          error: 'This account is no longer available. Refresh accounts.',
        });
      if (account.paused === body.paused)
        return respond(res, 200, {
          message: body.paused ? 'Account is already paused.' : 'Account is already resumed.',
        });
      await helper('set-paused', filename, String(body.paused));
      snapshot = null;
      const updated = (await getStatus(true)).data;
      const confirmed = updated.accounts.find((entry) => entry.id === body.id);
      if (!confirmed?.pauseAvailable || confirmed.paused !== body.paused)
        return respond(res, 503, {
          error: 'The account change could not be confirmed. Refresh accounts before trying again.',
        });
      return respond(res, 200, {
        message: body.paused
          ? 'Account paused. The proxy has restarted.'
          : 'Account resumed. The proxy has restarted.',
        status: dashboardStatus(updated),
      });
    }
    if (url.pathname === '/api/accounts/priority') {
      // Re-read immediately before writing: an open dialog can hold an outdated reserve.
      const status = await getStatus(true);
      const filename = status.authFiles.get(body.id);
      const account = status.data.accounts.find((entry) => entry.id === body.id);
      const reserve = body.reserveFiveHourPercent;
      if (
        !filename ||
        !account ||
        account.provider !== 'codex' ||
        !Number.isInteger(body.priority) ||
        Math.abs(body.priority) > 999999 ||
        typeof body.alias !== 'string' ||
        !/^[A-Za-z0-9 ._()+,/-]{1,64}$/.test(body.alias) ||
        (reserve !== undefined && !(Number.isInteger(reserve) && reserve >= 0 && reserve <= 99))
      ) {
        return respond(res, 400, {
          error:
            'Choose a valid Codex account, integer priority, alias (1–64 simple characters), and reserve (0–99%).',
        });
      }
      const settingsChanged = body.priority !== account.priority || body.alias !== account.alias;
      const reserveChanged =
        reserve !== undefined && reserve !== (account.reserveFiveHourPercent ?? 0);
      // Older plugins drop the reserve field when they rewrite their state, so never save one
      // unless the running plugin enforces it.
      if (reserveChanged && !status.data.schedulerPlugin?.reserveEnforced)
        return respond(res, 409, {
          error:
            'The running scheduler plugin does not enforce five-hour reserves. Install the reserve plugin first.',
        });
      if (reserve > (account.reserveFiveHourPercent ?? 0) && isWeeklyOnly(account))
        return respond(res, 409, {
          error:
            'This account reports only weekly usage, so the scheduler would skip it with a five-hour reserve. Refresh accounts, then lower or clear the reserve instead.',
        });
      if (!settingsChanged && !reserveChanged)
        return respond(res, 200, { message: 'No changes to save.' });
      if (settingsChanged)
        await helper('set-priority', filename, String(body.priority), body.alias);
      if (reserveChanged) await helper('set-reserve', filename, String(reserve));
      snapshot = null;
      return respond(res, 200, { message: 'Account settings saved. The proxy has restarted.' });
    }
    if (url.pathname === '/api/resets/use') {
      if (
        !['codex', 'claude'].includes(body.provider) ||
        typeof body.target !== 'string' ||
        !RESET_TARGET[body.provider].test(body.target)
      )
        return respond(res, 400, { error: 'Choose a valid Codex account or Claude reset.' });
      // Re-read immediately before using: the planner may have used or lost this reset already.
      const planner = (await getStatus(true)).data.resetPlanner;
      if (!planner)
        return respond(res, 409, { error: 'Using resets is unavailable on this server.' });
      if (
        !planner.resets.some(
          (entry) =>
            entry.provider === body.provider &&
            entry.useTarget === body.target &&
            !['used', 'expired'].includes(entry.state)
        )
      )
        return respond(res, 409, {
          error: 'This reset is no longer available. Refresh the dashboard.',
        });
      const outcome = parseResetResult(await helper('use-reset', body.provider, body.target));
      if (!outcome)
        return respond(res, 503, {
          error: 'The server quota helper returned no reset result. Refresh before trying again.',
        });
      const message = outcome.message ?? `The provider answered: ${outcome.result}.`;
      let refreshed;
      try {
        refreshed = dashboardStatus((await getStatus(true)).data);
      } catch {
        refreshed = undefined;
      }
      return respond(res, 200, { ...outcome, message, status: refreshed });
    }
    if (
      url.pathname === '/api/login/codex' ||
      url.pathname === '/api/login/claude' ||
      url.pathname === '/api/login/antigravity'
    ) {
      const cmd = url.pathname.endsWith('codex')
        ? 'codex-login'
        : url.pathname.endsWith('antigravity')
          ? 'antigravity-login'
          : 'claude-login';
      const output = await helper(cmd);
      return respond(res, 200, parseLogin(output));
    }
    if (url.pathname === '/api/login/callback') {
      const loginProvider = body.provider === 'antigravity' ? 'antigravity' : 'claude';
      const validUrl =
        loginProvider === 'antigravity'
          ? typeof body.url === 'string' &&
            /^http:\/\/(localhost|127\.0\.0\.1):51121\/oauth-callback\?[A-Za-z0-9._~%&=+:/-]{1,4096}$/.test(
              body.url
            )
          : typeof body.url === 'string' &&
            /^http:\/\/(localhost|127\.0\.0\.1):54545\/callback\?[A-Za-z0-9._~%&=+-]{1,4096}$/.test(
              body.url
            );
      if (!validUrl) {
        return respond(res, 400, {
          error:
            loginProvider === 'antigravity'
              ? 'Paste the full localhost:51121/oauth-callback URL from your browser after approving Google sign-in.'
              : 'Paste the full localhost:54545/callback URL from your browser after approving Claude sign-in.',
        });
      }
      const login = parseLogin(await helper(`${loginProvider}-login-callback`, body.url));
      const result = await verifyLoginStatus(
        login,
        async () => (await getStatus(true)).data.accounts
      );
      return respond(res, 200, result);
    }
    return respond(res, 404, { error: 'Unknown dashboard action.' });
  } catch (error) {
    return respond(res, 503, { error: error.message });
  } finally {
    mutationActive = false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const host of [tailnetIp, '127.0.0.1']) {
    const server = http.createServer((req, res) => {
      handler(req, res).catch(() => respond(res, 500, { error: 'Dashboard request failed.' }));
    });
    server.requestTimeout = 75000;
    server.headersTimeout = 10000;
    server.maxConnections = 64;
    server.on('error', (error) => {
      console.error(`Dashboard listener failed: ${error.code}`);
      process.exit(1);
    });
    server.listen(port, host, () => console.log(`Dashboard listening on ${host}:${port}`));
  }
}
