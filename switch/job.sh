#!/usr/bin/env bash
set -euo pipefail
scripts=$(realpath "${1:?script folder required}")
export III_ENGINE_BIN=$(realpath "${III_ENGINE_BIN:?engine binary required}")
test -x "$III_ENGINE_BIN"
for value in "${VITE_ENGINE_WS_URL:-}" "${III_ENGINE_WS_URL:-}" "${III_URL:-}"; do
  if [[ $value =~ :(49134|3113)([^0-9]|$) ]]; then echo 'Reserved port' >&2; exit 1; fi
done
export III_ENGINE_WS_URL=ws://127.0.0.1:9 III_URL=ws://127.0.0.1:9
export VITE_ENGINE_WS_URL=""
pnpm install --frozen-lockfile --ignore-scripts
for page in ade/ui session-manager/ui; do [ ! -d "$page" ] || pnpm --dir "$page" build; done
(
  cd ade/web
  pnpm run prebuild
  pnpm exec vite build --sourcemap hidden
  pnpm exec playwright install --with-deps chromium
)
export CARGO_TARGET_DIR="$PWD/target"
export CARGO_PROFILE_DEV_DEBUG=0
toolchain() { rustup show active-toolchain || rustup toolchain install; }
(cd ade && toolchain && SKIP_WEB_BUILD=1 cargo build --locked --bin ade)
(cd session-manager && toolchain && cargo build --locked --bin session-manager)
export COLD_START_ADE_BIN="$CARGO_TARGET_DIR/debug/ade"
export COLD_START_SESSION_MANAGER_BIN="$CARGO_TARGET_DIR/debug/session-manager"
node --test "$scripts/switch-profile.test.mjs"
node "$scripts/switch-profile.mjs" "${2:---route-websocket}"
