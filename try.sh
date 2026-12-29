#!/bin/bash
# try.sh SCRIPT: one stack with the programs in own/ in place of the released ones, the script on it, and down again.
set -uo pipefail
here=$PWD; dir=$(mktemp -d); mkdir -p "$dir/home" "$dir/agents" "$dir/data" "$here/pictures"
sed -e 's#@ENGINE@#ws://127.0.0.1:49300#; s#@MODEL@#http://127.0.0.1:49302#; s/@CONSOLE_PORT@/49301/' stack.yaml > "$dir/worker-compose.yaml"
for program in "${OWN_DIR:-own}"/*; do
  [ -f "$program" ] || continue
  w=$(basename "$program"); mkdir -p "$dir/workers/$w"; cp "$program" "$dir/workers/$w/$w"; chmod +x "$dir/workers/$w/$w"
  W=$w perl -0pi -e 's{(\n  $ENV{W}:\n    worker: )package://\S+\n    version: \S+\n}{$1path://./workers/$ENV{W}\n    working_dir: .\n    scripts:\n      run: workers/$ENV{W}/$ENV{W}\n}' "$dir/worker-compose.yaml"
  grep -q "path://./workers/$w\$" "$dir/worker-compose.yaml" || { echo "our $w is not in the stack"; exit 2; }
done
node fake-model.mjs 49302 > "$dir/model.log" 2>&1 & model=$!
(cd "$dir" && exec env HOME="$dir/home" III_TELEMETRY_ENABLED=false iii compose --up -f worker-compose.yaml) > "$dir/compose.log" 2>&1 & stack=$!
stop() { cp "$dir/compose.log" "$here/pictures/compose.log"; kill -INT "$stack"; kill "$model"; wait "$stack"; } 2>/dev/null
trap stop EXIT
ask() { iii call --engine ws://127.0.0.1:49300 "$1" --json '{}' 2>/dev/null; }
for _ in $(seq 240); do ask router::models::list | grep -q gpt-6-luna && ask harness::chat-settings::get >/dev/null && break; sleep 1; done
ask harness::chat-settings::get >/dev/null || { echo "the stack did not start"; tail -60 "$dir/compose.log"; exit 1; }
node "$1" ws://127.0.0.1:49300 http://127.0.0.1:49301/ http://127.0.0.1:49302 "$here/pictures" 2>&1 | grep -v OTel
