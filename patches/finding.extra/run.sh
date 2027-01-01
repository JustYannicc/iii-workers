#!/bin/bash
# Real row heights against their guesses, in the checked-out branch (cwd: ade/web).
cp "$(dirname "$0")/zz-heights.spec.ts" e2e/stress/transcript-zz-heights.spec.ts
pnpm exec playwright test -c e2e/stress/lists.config.ts --project=chromium --timeout 90000 transcript-zz-heights
