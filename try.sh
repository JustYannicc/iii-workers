#!/usr/bin/env bash
# try.sh SPEC [more for playwright]: one browser test file, against the programs in $GITHUB_WORKSPACE/bin.
set -euo pipefail
cd "$GITHUB_WORKSPACE/ade/web"
B=$GITHUB_WORKSPACE/bin
export III_BIN=$B/iii HARNESS_INTEGRATION_BIN=$B/harness-integration HARNESS_BIN=$B/harness CONSOLE_BIN=$B/ade QUEUE_BIN=$B/queue III_DIRECTORY_BIN=$B/iii-directory SESSION_MANAGER_BIN=$B/session-manager CONTEXT_MANAGER_BIN=$B/context-manager CRON_BIN=$B/cron STATE_BIN=$B/state DATABASE_BIN=$B/database
export CONSOLE_E2E_ARTIFACTS_DIR=$GITHUB_WORKSPACE/target/console-e2e TRY_REPO=$GITHUB_WORKSPACE TRY_BIN=$B TRY_PICS=$GITHUB_WORKSPACE/pics III_TELEMETRY_ENABLED=false
pnpm exec playwright test "e2e/$1" "${@:2}" --reporter=line --workers=1
