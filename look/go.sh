#!/usr/bin/env bash
# An engine of its own, iii's released workers, the harness and session-manager built from this commit, a made-up model.
set -uo pipefail
curl -fsSL https://install.iii.dev/iii/main/install.sh -o /tmp/i.sh && sh /tmp/i.sh >/tmp/i.log 2>&1 || { tail /tmp/i.log; exit 1; }
export PATH="$HOME/.local/bin:$HOME/.iii/bin:$PATH" III_TELEMETRY_ENABLED=false; III_BIN=$(command -v iii); export III_BIN; "$III_BIN" --version
rustup show active-toolchain || rustup toolchain install
pnpm --dir harness/ui build | tail -2; [ -d session-manager/ui ] && pnpm --dir session-manager/ui build | tail -2
(cd harness && cargo build --locked --all-features --bin harness 2>&1 | tail -3) & (cd session-manager && CARGO_TARGET_DIR=/tmp/sm cargo build --locked --all-features 2>&1 | tail -3) & wait
h=$(find "$PWD" -path '*/target/debug/harness' -type f | head -1); s=$(find /tmp/sm -path '*/debug/session-manager' -type f | head -1); [ -x "$h" ] && [ -x "$s" ] || { echo "not built: $h $s"; exit 1; }
chmod +x /tmp/look/scratch; D="$HOME/.t3/scratch/chat-scratch/$(basename "$PWD")"
BUILT="harness=$h session-manager=$s" /tmp/look/scratch up || { tail -60 "$D/compose.log"; exit 1; }
. "$D/ports"; export ENGINE_PORT
timeout 300 node /tmp/look/try-put-away.mjs; c=$?
[ $c = 0 ] || { grep -iE "archive|put away|observe|error|warn" "$D/compose.log" | tail -40 | cut -c1-400; ls "$D"; find "$D" -maxdepth 2 -name "*model*log" -exec grep -h observe {} + | tail; }
/tmp/look/scratch reset; exit $c
