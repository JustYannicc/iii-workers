#!/bin/bash
# The worktree page in a real browser, built with the new useWorkerLive and with main's. Runs in the repository's root.
set -euo pipefail
MAIN=123f0a0c36a610190bb083fd2a7bb8753a366f6d
P=$RUNNER_TEMP/pages; mkdir -p "$P"
pnpm --dir worktree/ui build && cp worktree/ui/dist/page.js "$P/new.js" && cp worktree/ui/dist/styles.css "$P/styles.css"
git fetch -q --depth 1 https://github.com/iii-hq/workers.git $MAIN
git checkout -q $MAIN -- packages/console-ui worktree/ui
pnpm --dir worktree/ui build && cp worktree/ui/dist/page.js "$P/main.js"
git checkout -q HEAD -- packages/console-ui worktree/ui
cmp -s "$P/new.js" "$P/main.js" && { echo "the two pages are the same"; exit 1; }
(cd ade/web && timeout 600 pnpm exec playwright install --with-deps "$1" >/dev/null)
node "$RUNNER_TEMP/in/try.mjs" "$PWD" "$P" "$1"
