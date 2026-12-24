#!/bin/bash
# try.sh LABEL [HARNESS_PROGRAM]: one stack, the try on it, and everything down again.
set -uo pipefail
label=$1 program=${2:-}; here=$PWD; dir=$(mktemp -d); mkdir -p "$dir/home" "$dir/agents" "$dir/data"
sed -e 's#@ENGINE@#ws://127.0.0.1:49300#; s#@MODEL@#http://127.0.0.1:49302#; s/@CONSOLE_PORT@/49301/' stack.yaml > "$dir/worker-compose.yaml"
if [ -n "$program" ]; then
  mkdir -p "$dir/workers/harness"; cp "$program" "$dir/workers/harness/harness"; chmod +x "$dir/workers/harness/harness"
  perl -0pi -e 's{(\n  harness:\n    worker: )package://\S+\n    version: \S+\n}{$1path://./workers/harness\n    working_dir: .\n    scripts:\n      run: workers/harness/harness\n}' "$dir/worker-compose.yaml"
  grep -q 'path://./workers/harness$' "$dir/worker-compose.yaml" || { echo "our harness is not in the stack"; exit 2; }
fi
node fake-model.mjs 49302 > "$dir/model.log" 2>&1 & model=$!
(cd "$dir" && exec env HOME="$dir/home" III_TELEMETRY_ENABLED=false iii compose --up -f worker-compose.yaml) > "$dir/compose.log" 2>&1 & stack=$!
large=
stop() { [ -n "$large" ] && kill "$large"; kill -INT "$stack"; kill "$model"; wait "$stack"; } 2>/dev/null
trap stop EXIT
ask() { iii call --engine ws://127.0.0.1:49300 "$1" --json '{}' 2>/dev/null; }
for _ in $(seq 240); do ask router::models::list | grep -q gpt-6-luna && ask harness::chat-settings::get >/dev/null && break; sleep 1; done
ask harness::chat-settings::get >/dev/null || { echo "$label | the stack did not start"; tail -40 "$dir/compose.log"; exit 1; }
node large.mjs ws://127.0.0.1:49300 1900 37000 110 > "$dir/large.log" 2>&1 & large=$!
for _ in $(seq 180); do grep -q '^large' "$dir/large.log" && break; sleep 1; done; cat "$dir/large.log" | grep '^large'
node "${SCRIPT:-try-stop.mjs}" ws://127.0.0.1:49300 $([ "${SCRIPT:-}" = cut-turn.mjs ] || echo http://127.0.0.1:49301/) "$label" "$here/pictures" 2>&1 | grep -v OTel
