#!/bin/sh
# Synthetic stand-in for the quota helper, for browser checks of the reset planner only.
# Answers status, reset-calendar, and use-reset with fixture data; nothing is ever used or changed.
#
#   bun run build:tailnet
#   DASHBOARD_HELPER="$PWD/tests/fixtures/reset-planner-helper.sh" \
#     DASHBOARD_TAILNET_IP=::1 DASHBOARD_PORT=8399 node server/dashboard.mjs
#   open http://127.0.0.1:8399/#quota
#
# Add DASHBOARD_READ_ONLY=1 to check that the "Use now" buttons are hidden.
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
# The dashboard runs helpers with PATH=/usr/bin:/bin, so look for Node explicitly.
for node in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "${HOME:-/nonexistent}/.local/bin/node"; do
  [ -x "$node" ] && exec "$node" "$dir/resetPlannerScenario.mjs" "$@"
done
echo "synthetic helper: node not found" >&2
exit 1
