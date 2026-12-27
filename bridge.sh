#!/usr/bin/env bash
# configuration::set with `expected` against real engines: one alone, one through the bridge to
# another, and one through the bridge to a released engine that does not know the field.
set -uo pipefail
NEW=$(realpath "$NEW"); D=$(mktemp -d); bad=0
pids=(); trap 'kill "${pids[@]}" 2>/dev/null; rm -rf -- "$D"' EXIT
engine() { # name binary port adapter
  mkdir -p "$D/$1"; printf 'workers:\n  - name: configuration\n    config:\n      adapter: %s\n  - name: iii-worker-manager\n    config:\n      host: 127.0.0.1\n      port: %s\n' "$4" "$3" > "$D/$1/engine.yaml"
  (cd "$D/$1" && exec "$2" --config engine.yaml --no-update-check) > "$D/$1.log" 2>&1 & pids+=($!)
  for _ in $(seq 60); do call "$3" engine::workers::list '{}' >/dev/null 2>&1 && return; sleep 0.5; done
  echo "$1 never answered"; tail -40 "$D/$1.log"; exit 1
}
call() { "$NEW" call --engine "ws://127.0.0.1:$1" "$2" --json "$3" 2>&1; }
want() { # what, pattern, text
  if grep -q -- "$2" <<<"$3"; then echo "ok   $1"; else echo "BAD  $1: wanted $2, got: $3"; bad=1; fi
}
stored() { call "$1" configuration::get '{"id":"shop","raw":true}' | tr -d ' \n'; }
register='{"id":"shop","name":"Shop","description":"made up","schema":{"type":"object"},"initial_value":{"a":1.0}}'
engine far "$NEW" 49601 "{ name: fs, config: { directory: ./config } }"
engine old "$OLD" 49602 "{ name: fs, config: { directory: ./config } }"
for p in 49601 49602; do call $p configuration::register "$register" >/dev/null; done
engine near "$NEW" 49603 "{ name: bridge, config: { bridge_url: 'ws://127.0.0.1:49601' } }"
engine near-old "$NEW" 49604 "{ name: bridge, config: { bridge_url: 'ws://127.0.0.1:49602' } }"

want "saves with what was read" '"a": *2' "$(call 49601 configuration::set '{"id":"shop","value":{"a":2},"expected":{"a":1}}')"
want "refuses an old reading" VALUE_CHANGED "$(call 49601 configuration::set '{"id":"shop","value":{"a":3},"expected":{"a":1}}')"
want "and keeps what is stored" '"a":2' "$(stored 49601)"
want "refuses through the bridge" VALUE_CHANGED "$(call 49603 configuration::set '{"id":"shop","value":{"a":3},"expected":{"a":1}}')"
want "and keeps what is stored there" '"a":2' "$(stored 49601)"
want "saves through the bridge" '"a": *4' "$(call 49603 configuration::set '{"id":"shop","value":{"a":4},"expected":{"a":2}}')"
want "which arrives there" '"a":4' "$(stored 49601)"
want "says that an older engine cannot compare" EXPECTED_UNSUPPORTED "$(call 49604 configuration::set '{"id":"shop","value":{"a":9},"expected":{"a":7}}')"
want "and saves nothing there" '"a":1' "$(stored 49602)"
want "saves there without the field, as before" '"a": *5' "$(call 49604 configuration::set '{"id":"shop","value":{"a":5}}')"
# A memory-only value here, and a change there while this engine is told of it as usual.
want "a memory-only value here" '"a": *8' "$(call 49603 configuration::set '{"id":"shop","value":{"a":8},"flush":false}')"
want "is what is compared" VALUE_CHANGED "$(call 49603 configuration::set '{"id":"shop","value":{"a":9},"expected":{"a":4}}')"
want "and is saved over" '"a": *4' "$(call 49603 configuration::set '{"id":"shop","value":{"a":4},"expected":{"a":8}}')"
want "a memory-only value before an older engine" '"a": *8' "$(call 49604 configuration::set '{"id":"shop","value":{"a":8},"flush":false}')"
want "is not saved there with the field" EXPECTED_UNSUPPORTED "$(call 49604 configuration::set '{"id":"shop","value":{"a":9},"expected":{"a":8}}')"
want "which keeps its own" '"a":5' "$(stored 49602)"
for i in $(seq 8); do call 49601 configuration::set "{\"id\":\"shop\",\"value\":{\"a\":10$i},\"expected\":{\"a\":4}}" > "$D/race-$i" & racers[$i]=$!; done; wait "${racers[@]}"
want "one of eight at once wins" '^1 7$' "$(grep -L VALUE_CHANGED "$D"/race-* | wc -l) $(grep -l VALUE_CHANGED "$D"/race-* | wc -l)"
[ $bad = 0 ] || tail -n 30 "$D"/*.log
exit $bad
