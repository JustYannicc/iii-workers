#!/usr/bin/env bash
# The CPUs overloaded by a made-up chat, on an engine of its own: is it told, and is the chat named?
set -uo pipefail
D=$(mktemp -d); pids=(); trap 'kill "${pids[@]}" 2>/dev/null; pkill -P $$ 2>/dev/null; rm -rf -- "$D"' EXIT
printf 'workers:\n  - name: iii-worker-manager\n    config:\n      host: 127.0.0.1\n      port: 49666\n' > "$D/engine.yaml"
(cd "$D" && exec "$III" --config engine.yaml --no-update-check) > "$D/engine.log" 2>&1 & pids+=($!)
ask() { "$III" call --engine ws://127.0.0.1:49666 "$1" --json '{}' 2>&1; }
for _ in $(seq 60); do ask engine::workers::list >/dev/null && break; sleep 0.5; done
printf 'idle_interval_ms: 1000\n' > "$D/system.yaml"
"$SYSTEM" --config "$D/system.yaml" --url ws://127.0.0.1:49666 > "$D/system.log" 2>&1 & pids+=($!)
wait_for() { # seconds, jq test
  for _ in $(seq "$1"); do out=$(ask system::trouble); jq -e "$2" <<<"$out" >/dev/null 2>&1 && return 0; sleep 1; done
  echo "never: $2"; echo "$out"; ask system::snapshot | jq '{cpu: .cpu.usage, load: .cpu.load, pressure}'; tail -20 "$D/system.log"; return 1
}
wait_for 20 '.troubles == []' || exit 1
echo "ok   nothing to tell at first"
hogs=()
for _ in $(seq $((4 * $(nproc)))); do env III_SESSION_ID=s_made_up MADE_UP_KEY=never-shown yes > /dev/null & hogs+=($!); done
wait_for 200 '.troubles[0].kind == "cpu" and .troubles[0].users[0].session_id == "s_made_up"' || exit 1
echo "ok   overload told, and the chat named first"; jq -c . <<<"$out"
grep -q never-shown <<<"$out$(cat "$D/system.log")" && { echo "BAD  something else of the environment got out"; exit 1; }
kill "${hogs[@]}"
wait_for 150 '.troubles == []' || exit 1
echo "ok   over once it is calm"
