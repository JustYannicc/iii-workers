#!/bin/bash
# try.sh PROGRAM WEB: an engine of its own on loopback with a real Codex on the PATH and a made-up model, console.mjs on it, all down again.
set -uo pipefail
program=$(realpath "$1"); web=$(cd "$2" && pwd -P); here=$(cd "$(dirname "$0")" && pwd -P); dir=$(mktemp -d "$here/run.XXXX")
mkdir -p "$dir/home/.codex" "$dir/agents" "$dir/data" "$dir/work" "$dir/workers/acp-client" "$here/logs"
install -m 755 "$program" "$dir/workers/acp-client/acp-client"
sed "s#@DIR@#$dir#" "$here/stack.yaml" > "$dir/worker-compose.yaml"
cat > "$dir/home/.codex/config.toml" <<T
model = "made-up"
model_provider = "here"
features.plugins = false
features.default_mode_request_user_input = true
features.multi_agent_v2 = true
suppress_unstable_features_warning = true
[model_providers.here]
name = "Here"
base_url = "http://127.0.0.1:49722/v1"
wire_api = "responses"
requires_openai_auth = false
T
(cd "$dir/work" && git init -q . && git -c user.name=a -c user.email=a@example.com commit -q --allow-empty -m one && echo hi > greet.txt)
touch "$here/logs/model.jsonl"
(cd "$dir/work" && exec node "$here/model.mjs" 49722 "$here/logs/model.jsonl") > "$here/logs/model.log" 2>&1 & model=$!
(cd "$dir" && exec env -i HOME="$dir/home" PATH="$PATH" TERM=dumb LANG=en_US.UTF-8 III_TELEMETRY_ENABLED=false iii compose --up -f worker-compose.yaml) > "$here/logs/compose.log" 2>&1 & stack=$!
stop() { trap - EXIT; kill "$model" 2>/dev/null; kill -INT "$stack" 2>/dev/null; for _ in $(seq 20); do kill -0 "$stack" 2>/dev/null || break; sleep 1; done; kill -9 "$stack" 2>/dev/null; cp -R "$dir/.iii/compose/default/logs" "$here/logs/workers" 2>/dev/null; rm -rf -- "$dir"; }
trap stop EXIT
ask() { env -i HOME="$dir/home" PATH="$PATH" III_TELEMETRY_ENABLED=false iii call --engine ws://127.0.0.1:49720 "$1" --json "$2" 2>/dev/null; }
for _ in $(seq 180); do kill -0 "$stack" 2>/dev/null || break; ask harness::harnesses::models '{"harness":"acp-codex"}' | grep -q '"id"' && { ready=1; break; }; sleep 1; done
ask harness::harnesses::list '{}' > "$here/logs/harnesses.json"; ask harness::harnesses::models '{"harness":"acp-codex"}' > "$here/logs/models.json"
[ -n "${ready:-}" ] || { echo "Codex did not get ready"; tail -40 "$here/logs/compose.log"; head -c 3000 "$here/logs/harnesses.json"; exit 2; }
cp "$here/console.mjs" "$web/zz-console.mjs"
(cd "$web" && node zz-console.mjs "$dir/work" "$here/pictures" "$here/logs")
