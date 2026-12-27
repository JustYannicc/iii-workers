#!/usr/bin/env bash
# The list in a running console: an engine and workers of its own, a made-up model.
set -uo pipefail
curl -fsSL https://install.iii.dev/iii/main/install.sh -o /tmp/i.sh && sh /tmp/i.sh >/tmp/i.log 2>&1 || { tail /tmp/i.log; exit 1; }
export PATH="$HOME/.local/bin:$HOME/.iii/bin:$PATH" III_TELEMETRY_ENABLED=false; III_BIN=$(command -v iii); export III_BIN; "$III_BIN" --version
(cd ade/web && pnpm exec playwright install --with-deps chromium >/tmp/pw.log 2>&1) || { tail /tmp/pw.log; exit 1; }
chmod +x /tmp/look/scratch; mkdir -p /tmp/pics
/tmp/look/scratch up || { tail -40 "$HOME/.t3/scratch/chat-scratch/$(basename "$PWD")/compose.log"; exit 1; }
/tmp/look/scratch web || exit 1
. "$HOME/.t3/scratch/chat-scratch/$(basename "$PWD")/ports"
cp /tmp/look/${1:-try-folded}.mjs ade/web/node_modules/.try.mjs
PAGE_URL=http://localhost:$WEB_PORT/ SHOTS=/tmp/pics node ade/web/node_modules/.try.mjs; c=$?
/tmp/look/scratch reset; exit $c
