#!/bin/bash
# try.sh PROGRAMS WEB: an engine of its own on loopback, the console page from WEB in front, console.mjs on it, all down again.
set -uo pipefail
programs=$(cd "$1" && pwd -P); web=$(cd "$2" && pwd -P); here=$(cd "$(dirname "$0")" && pwd -P); dir=$(mktemp -d "$here/run.XXXX")
mkdir -p "$dir/home" "$dir/agents" "$dir/data" "$here/logs"
for w in harness llm-router provider-anthropic context-manager; do mkdir -p "$dir/workers/$w"; cp "$programs/$w" "$dir/workers/$w/"; chmod +x "$dir/workers/$w/$w"; done
sed "s#@DIR@#$dir#" "$here/stack.yaml" > "$dir/worker-compose.yaml"
node "$here/model.mjs" 49722 "$here/logs/model.jsonl" & model=$!
(cd "$dir" && exec env -i HOME="$dir/home" PATH="$PATH" TERM=dumb LANG=en_US.UTF-8 III_TELEMETRY_ENABLED=false iii compose --up -f worker-compose.yaml) > "$here/logs/compose.log" 2>&1 & stack=$!
(cd "$web" && node scripts/generate-vendor-shims.mjs >/dev/null 2>&1; III_ENGINE_URL=ws://127.0.0.1:49720 III_CONSOLE_URL=http://127.0.0.1:49721 exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 49723 --strictPort) > "$here/logs/web.log" 2>&1 & page=$!
stop() { trap - EXIT; kill "$page" "$model" 2>/dev/null; kill -INT "$stack" 2>/dev/null; for _ in $(seq 20); do kill -0 "$stack" 2>/dev/null || break; sleep 1; done; kill -9 "$stack" 2>/dev/null; cp -R "$dir/.iii/compose/default/logs" "$here/logs/workers" 2>/dev/null; rm -rf -- "$dir"; }
trap stop EXIT
touch "$here/logs/model.jsonl"
ask() { env -i HOME="$dir/home" PATH="$PATH" III_TELEMETRY_ENABLED=false iii call --engine ws://127.0.0.1:49720 "$1" --json '{}' 2>/dev/null; }
for _ in $(seq 180); do kill -0 "$stack" 2>/dev/null || break; ask router::models::list | grep -q claude-opus-5-5 && ask harness::chat-settings::get > /dev/null && { ready=1; break; }; sleep 1; done
[ -n "${ready:-}" ] || { echo "the stack did not start"; tail -40 "$here/logs/compose.log"; exit 2; }
cp "$here/console.mjs" "$web/zz-console.mjs"
(cd "$web" && node zz-console.mjs "$here/logs/model.jsonl" "$here/pictures")
