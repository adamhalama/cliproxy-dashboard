# Lenovo CLI Proxy dashboard

A quota-focused fork of [CLI Proxy API Management Center](https://github.com/router-for-me/Cli-Proxy-API-Management-Center), built for the always-on Lenovo T450 server. The original upstream frontend and MIT license are preserved; its documentation is in [README_UPSTREAM.md](README_UPSTREAM.md).

Open **http://t450-server.tail8f1c78.ts.net:8318/#quota** while connected to Tailscale as the dashboard owner. The listener binds only to the server’s Tailscale IPv4 address and loopback. Tailscale encrypts peer traffic; the dashboard checks the connecting peer’s Tailscale identity. It does not use Funnel or a public network listener.

**No dashboard password or client API token is required.** The owner’s GitHub-linked Tailscale identity authorizes access to both the dashboard and its API:

| Client | Token-free base URL |
| --- | --- |
| Codex / OpenAI-compatible | `http://t450-server.tail8f1c78.ts.net:8318/v1` |
| Claude / Anthropic-compatible | `http://t450-server.tail8f1c78.ts.net:8318` |

The `/v1/` bridge forwards streaming requests to the loopback proxy and authenticates internally using the existing agent client `token-helper`. The client sends no authorization header. Existing clients using the key-protected HTTPS 8443 endpoint keep working.

## What it does

- Dark sidebar, provider tabs, combined quota summaries, and account ledgers modeled on the supplied CPAMC screenshots.
- Shows remaining quota, reset countdowns, manual reset allowances, weekly-only seats, blocked sign-ins, and unavailable readings.
- Shows Claude's reported weekly and model-specific usage, reset times, dollar credit pools, and extra-usage spending and monthly limits. Values are sampled, with stale and missing readings labeled.
- Filters and searches accounts; displays the configured Codex routing order.
- Reads the existing scheduler and Claude timer through the installed `cliproxy-quota status` helper.
- Supports deliberate Codex device sign-in and Claude reauthentication with a callback paste step.
- Reconnect checks the selected account, refreshes scheduler status after sign-in, and keeps the result visible. Saved credentials, pending verification, authentication blocks, and quota wake-up retries have distinct feedback.
- Manage any Codex or Claude account to pause new requests, then resume from its gray row. Pausing preserves sign-in, priority, and reserves, and removes the account from capacity totals and configured routing order. The action briefly restarts the proxy and requires an installed helper that reports account-control support.
- Reviews alias/priority changes before saving. A save invokes the installed helper and briefly restarts the proxy.
- Offers a token-free tailnet API on 8318 while preserving the existing HTTPS 8443 gateway and T3 on HTTPS 443.

The dashboard’s ordinary refresh reads **saved provider observations**. Codex usage comes from a read-only collector, checked every five minutes or with **Refresh Codex usage**. Each account shows its successful observation time and failed check state. Scheduler reset-probe baselines provide schedules only, never percentages. Missing, stale and blocked readings do not contribute to current Codex capacity. Claude is sampled by its five-minute timer and shows all reported limits after its collector upgrade below. Missing values stay unavailable; manual reset balances require the collector upgrade below. The configured routing order is explanatory, not evidence of which account handled the last request.

An administrator installs the Codex collector without restarting the proxy:

```bash
sudo bash /srv/agents/easycliproxy-quota-setup/server/install-codex-usage.sh
```

Details and synthetic collector/helper contract tests: [collector documentation](https://github.com/adamhalama/easycliproxy-quota-setup/blob/main/server/CODEX-USAGE.md).

Deployment leaves the established policy intact: Plus and Team priority 100, earliest weekly reset first, Pro Lite priority 0 as weekly-only overflow, and existing window activation. The proxy’s management API remains disabled. The adapter never reads OAuth credentials, proxy config, or scheduler files directly.

## Build and deploy

### Automatic production updates

On the Lenovo, enable the unprivileged deployment timer once:

```sh
bash deploy/install-auto-deploy.sh
```

The timer checks this fork's `main` every minute. For each new commit it creates
an isolated release, installs the locked dependencies, runs `bun run verify`,
and builds `build:tailnet` last. Only a passing build replaces the dashboard
service. It checks `/api/health` and compares the served HTML with that release;
a failed activation restores the previous service. No GitHub runner, inbound
webhook, or new deployment secret is required. GitHub access uses the server's
existing Git configuration. A network or build failure leaves production as-is
and retries on the next tick. Deployment takes the build time plus up to a minute.

```sh
systemctl --user list-timers cliproxy-dashboard-deploy.timer
journalctl --user -u cliproxy-dashboard-deploy.service
cat ~/.local/state/cliproxy-dashboard-deploy/deployed-revision
systemctl --user start cliproxy-dashboard-deploy.service # check immediately
systemctl --user disable --now cliproxy-dashboard-deploy.timer # pause updates
```

The automation script is installed in `~/.local/libexec/cliproxy-dashboard`;
rerun its installer after changing the automation itself. Releases and the
previous service unit are retained in `~/.local/state/cliproxy-dashboard-deploy`
for rollback. Monitor this directory's disk usage and remove unused releases
as needed, retaining the active and previous releases. Existing user lingering
keeps the timer working after logout and reboot.

This deploys the dashboard UI and Node adapter only. Root-owned quota helpers
from the separate setup repository still require an administrator installation.
Merging that repository does not install those privileged scripts.

### Manual deployment

Requires Node.js 24, Bun 1.3.14, systemd user services, Tailscale, and the root-owned `/usr/local/sbin/cliproxy-quota` helper with the existing narrow sudo rule. User lingering must already be enabled for boot persistence.

```sh
bun install --frozen-lockfile
bun run verify
bun run build:tailnet
bash deploy/install-user-service.sh
```

The tailnet build replaces only the HTML entry with `src/tailnet-main.tsx` and produces a single `dist/index.html`. `bun run build` still builds upstream’s v8 Management API frontend. Always run `build:tailnet` last before deploying this dashboard.

The installer atomically copies the built page into `.runtime/dashboard.html`, which the service serves through `DASHBOARD_HTML`. Later verification builds do not replace the running dashboard’s page; a new page goes live only when the installer runs.

```sh
systemctl --user status cliproxy-dashboard.service
journalctl --user -u cliproxy-dashboard.service --no-pager -n 30
curl http://127.0.0.1:8318/api/health
```

Configuration defaults in `deploy/cliproxy-dashboard.service` target this Lenovo. Adjust `DASHBOARD_TAILNET_IP`, `DASHBOARD_TAILNET_HOST`, `DASHBOARD_OWNER`, and `DASHBOARD_PORT` for another node. No access tokens or credentials go in the service or repository. The API bridge reuses `/home/agent/.config/easycli/token-helper` on the server; adapt that path for another account. The server enforces its hostname allowlist, checks peer identity, and blocks cross-origin writes. Dashboard settings actions use an automatic in-memory CSRF token; this is not a password or client API requirement. Sign-in URLs/codes are shown only after a user action; callback URLs are never logged or stored by the adapter.

## Live-account preview

On the Lenovo, build the tailnet page and install a separate preview listener:

```sh
bun run build:tailnet
bash deploy/install-preview-service.sh 8324
```

Open **http://t450-server.tail8f1c78.ts.net:8324/#quota** as the Tailscale owner.
This preview controls the live accounts: pause/resume briefly restarts the proxy, and **Use now** spends a real reset.
It uses the same installed helper and leaves the main dashboard listener on 8318.
To remove the preview:

```sh
systemctl --user disable --now cliproxy-dashboard-preview-8324.service
rm ~/.config/systemd/user/cliproxy-dashboard-preview-8324.service
systemctl --user daemon-reload
```

## Verification and rollback

Adapter and HTTP-boundary regressions are in `tests/tailnetDashboard.test.ts` and `tests/tailnetResetPlanner.test.ts`; the upstream tests remain available. Browser validation should cover quota filters, account search, read-only connection details, login dialogs, priority review/cancel, pause/resume availability, and mobile layout. Pause tests use a disposable helper stub; real account changes require an explicit click. Do not start OAuth flows or write priorities as a routine UI test.

```sh
python3 deploy/verify-api.py          # token-free model list and origin boundary
python3 deploy/verify-api.py --models # also tests Codex/Claude streaming and cancellation
```

To remove this dashboard without changing the proxy:

```sh
systemctl --user disable --now cliproxy-dashboard.service
rm ~/.config/systemd/user/cliproxy-dashboard.service
systemctl --user daemon-reload
```

No proxy restart, gateway change, or server reboot is needed for deployment or rollback.

## Codex manual reset reporting

The Codex summary and each account row show reported manual reset allowances,
including the applicable count when supplied. Cached allowances stay labeled
and do not contribute to summary totals. Missing balances show **Not reported**.
No reset credits are spent by viewing or refreshing the dashboard.

Click any manual reset expiration date to switch all accounts between local
dates and time remaining (days, hours, or minutes). Click again to restore dates;
Enter and Space work too. Countdowns update with the dashboard's 30-second clock.
The choice stays while navigating or filtering and resets to dates on page reload.

Upgrade an existing Codex collector from an administrator session:

```sh
sudo bash /srv/agents/easycliproxy-quota-setup/server/install-codex-manual-resets.sh
```

This updates the read-only collector and its sanitized export, preserves other
installed helper changes, and refreshes usage without restarting the proxy.

## Claude usage collector upgrade

Detailed Claude usage requires the upgraded collector and status helper in
[easycliproxy-quota-setup](https://github.com/adamhalama/easycliproxy-quota-setup/blob/main/server/CLAUDE_USAGE.md).
The dashboard remains compatible with the previous helper, showing unavailable
detail until that upgrade is installed. The adapter uses the helper's new
quota-only `claude usage:` line and never reads credentials or state directly.

An administrator on the Lenovo must install the root-owned scripts:

```sh
sudo bash /srv/agents/easycliproxy-quota-setup/server/install-claude-usage.sh
```

The installer backs up both scripts and runs one normal quota check. The
five-minute timer keeps collecting usage afterward. General weekly usage appears
in the existing ledger; model windows, dollar pools, and enabled/disabled extra
usage appear beneath the Claude row. Extra usage amounts are converted from
cents to dollars. Optional limits appear only when Anthropic supplies them.

Design work uses Anthropic’s [frontend-design skill](https://github.com/anthropics/skills/tree/main/skills/frontend-design), included with its license under `docs/design/`.

## Claude limit resets

Claude account rows show the reported reset balance. Expand **Show usage details**
for each grant's label, remaining count, expiry, and the limits it clears. Partial
resets such as Fable are distinguished from full weekly resets. Failed, overdue,
and paused observations stay labeled as cached; missing balances are not zero.
Viewing and refreshing never redeem a reset.

This needs the matching Claude collector/helper upgrade in
[easycliproxy-quota-setup](https://github.com/adamhalama/easycliproxy-quota-setup/blob/main/server/CLAUDE_USAGE.md).
Older helpers keep working and show reset details as not reported.

## Reset planner

When the quota helper reports its reset planner, each Codex reset expiry group
and each Claude grant shows when the server will use it automatically
("Used automatically from … if still unused"), the planner's note, and a badge
once it is used, expired, or failed. **Use now** uses one reset immediately
after a confirmation. For Codex it spends the account's credit that expires
first; Codex resets only apply when a limit is more than 20% used. The button is
hidden in read-only previews and for resets the planner does not list.

`POST /api/resets/use` takes `{provider: "codex"|"claude", target}`, where the
target is the Codex account id or the Claude grant id. It follows the same
token, origin, read-only, and one-action-at-a-time rules as the other actions,
re-reads the planner, and refuses targets that are unknown, used, or expired.
It runs `cliproxy-quota use-reset` and answers with the provider's result and
message (HTTP 200) or 503 when the helper fails. A use can take up to a minute.

The **Reset planner** on the quota page shows phone push status, recent events
and reset news. Use **Download .ics** for a snapshot or **Copy URL** to subscribe
to the live feed. Keep Tailscale on so Calendar can refresh it.

- **Mac:** In Calendar, choose **File → New Calendar Subscription** and paste
  the HTTP address from **Copy URL**. Set **Location** to **On My Mac** because
  iCloud can't reach the tailnet.
- **iPhone:** Open **Settings → Apps → Calendar → Calendar Accounts** (on iOS 17
  and earlier, **Settings → Calendar → Accounts**). Choose **Add Account → Other →
  Add Subscribed Calendar** and paste the copied address.

`GET /resets.ics` serves `cliproxy-quota reset-calendar` as `text/calendar`,
cached for 60 seconds, and answers 404 until a calendar exists. Calendar apps
fetch it without the dashboard token; the hostname and Tailscale-owner checks
still apply. All planner text is shown as plain text; news links open only when
they use `https://`.

Helpers without the `reset planner:` status line keep working: the new controls
stay hidden and both routes answer 409. For browser checks without the real
helper, `tests/fixtures/reset-planner-helper.sh` answers with synthetic data and
never uses a reset; its header shows how to run it.
