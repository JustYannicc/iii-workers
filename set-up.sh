#!/usr/bin/env bash
# What both browser jobs need, in the checkout of the console: its packages, a browser, its pages.
set -euo pipefail
npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
cd ade/web
# Not `--with-deps`: that fetches packages from Ubuntu's server, which took 21 minutes on 25 December.
# They are only fetched when the browser doesn't start without them.
starts() { node -e "require('@playwright/test').chromium.launch().then((b) => b.close()).catch((e) => { console.error(String(e.message).slice(0, 1500)); process.exit(1) })"; }
for _ in 1 2 3; do timeout 240 pnpm exec playwright install chromium && break; echo "again"; done
starts || { timeout 600 pnpm exec playwright install-deps chromium; starts; }
# A debug build of the console reads its pages from this folder, they aren't in the binary.
node scripts/generate-vendor-shims.mjs && pnpm exec vite build && ls dist/index.html
