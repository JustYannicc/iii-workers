#!/bin/bash
# up.sh HARNESS WEB BROWSER SIZE: an engine of its own on loopback, the built page of WEB on it, try.mjs, all down again. `iii` is on the PATH.
set -uo pipefail
program=$(realpath "$1"); web=$(cd "$2" && pwd -P); here=$(cd "$(dirname "$0")" && pwd -P); dir=$(mktemp -d "$here/run.XXXX"); out=$here/out; mkdir -p "$out"
mkdir -p "$dir/home/.iii/compose" "$dir/agents" "$dir/data" "$dir/workers/harness"
[ -d "$HOME/.iii/compose/packages" ] && ln -s "$HOME/.iii/compose/packages" "$dir/home/.iii/compose/packages"
install -m 755 "$program" "$dir/workers/harness/harness"; sed "s#@DIR@#$dir#" "$here/stack.yaml" > "$dir/worker-compose.yaml"
node "$here/model.mjs" 21732 > "$out/model.log" 2>&1 & model=$!
(cd "$dir" && exec env -i HOME="$dir/home" PATH="$PATH" TERM=dumb LANG=en_US.UTF-8 III_TELEMETRY_ENABLED=false iii compose --up -f worker-compose.yaml) > "$out/compose.log" 2>&1 & stack=$!
(cd "$web" && III_ENGINE_URL=ws://127.0.0.1:21730 III_CONSOLE_URL=http://127.0.0.1:21731 exec node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 21733 --strictPort) > "$out/web.log" 2>&1 & page=$!
stop() { trap - EXIT; rm -f "$web/node_modules/.kept-try.mjs"; kill "$model" "$page" 2>/dev/null; kill -INT "$stack" 2>/dev/null; for _ in $(seq 20); do kill -0 "$stack" 2>/dev/null || break; sleep 1; done; kill -9 "$stack" 2>/dev/null; rm -rf -- "$dir"; }
trap stop EXIT
ask() { env -i HOME="$dir/home" PATH="$PATH" III_TELEMETRY_ENABLED=false iii call --engine ws://127.0.0.1:21730 "$1" --json "$2" 2>/dev/null; }
for _ in $(seq 180); do kill -0 "$stack" 2>/dev/null || break; ask router::models::list '{}' | grep -q claude-made-up && ask harness::chat-settings::get '{}' > /dev/null && curl -sf -o /dev/null http://127.0.0.1:21733/ && { ready=1; break; }; sleep 1; done
[ -n "${ready:-}" ] || { echo "the stack did not get ready"; tail -40 "$out/compose.log"; tail -5 "$out/web.log"; exit 2; }
cp "$here/try.mjs" "$web/node_modules/.kept-try.mjs"
(cd "$web" && TRY_ENGINE=ws://127.0.0.1:21730 node node_modules/.kept-try.mjs http://localhost:21733/ "$out" "$3" "$4")
