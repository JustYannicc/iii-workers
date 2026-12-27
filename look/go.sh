#!/usr/bin/env bash
# The agent's change in a running console: an engine of its own, the ade worker built from this commit, a made-up model.
set -uo pipefail
curl -fsSL https://install.iii.dev/iii/main/install.sh -o /tmp/i.sh && sh /tmp/i.sh >/tmp/i.log 2>&1 || { tail /tmp/i.log; exit 1; }
export PATH="$HOME/.local/bin:$HOME/.iii/bin:$PATH" III_TELEMETRY_ENABLED=false; III_BIN=$(command -v iii); export III_BIN; "$III_BIN" --version
(cd ade/web && pnpm exec playwright install --with-deps chromium >/tmp/pw.log 2>&1) || { tail /tmp/pw.log; exit 1; }
rustup show active-toolchain || rustup toolchain install
(cd ade && CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked --all-features 2>&1 | tail -5) || exit 1
built=$(find "$PWD" -path '*/target/debug/ade' -type f | head -1); [ -x "$built" ] || { echo "no ade"; exit 1; }
chmod +x /tmp/look/scratch; mkdir -p /tmp/pics
BUILT="ade=$built" /tmp/look/scratch up || { tail -40 "$HOME/.t3/scratch/chat-scratch/$(basename "$PWD")/compose.log"; exit 1; }
/tmp/look/scratch web || exit 1
. "$HOME/.t3/scratch/chat-scratch/$(basename "$PWD")/ports"
sdk=$(ls -d "$PWD"/node_modules/.pnpm/iii-sdk@*/node_modules/iii-sdk | tail -1); cp /tmp/look/holder.mjs "$(dirname "$sdk")/.holder.mjs"
node "$(dirname "$sdk")/.holder.mjs" "ws://127.0.0.1:$ENGINE_PORT" > /tmp/holder.log 2>&1 & holder=$!
cp /tmp/look/try-arrange.mjs ade/web/node_modules/.try.mjs
PAGE_URL=http://localhost:$WEB_PORT/ SHOTS=/tmp/pics timeout 780 node ade/web/node_modules/.try.mjs; c=$?
kill $holder; [ $c = 0 ] || tail -3 /tmp/holder.log; /tmp/look/scratch reset; exit $c
