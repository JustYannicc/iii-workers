#!/usr/bin/env bash
# look.sh TEST: the smallest stack the test passes with, then the frames when it has 200 KB less.
set -uo pipefail
T=$1; B=$(cargo test --locked --all-features --lib --no-run --message-format=json 2>/dev/null | jq -r 'select(.executable != null and .target.name == "harness" and .profile.test) | .executable' | tail -1); echo "$B"; test -x "$B" || exit 1
runs() { RUST_MIN_STACK=$1 timeout 60 "$B" --exact "$T" > /dev/null 2>&1; }
least=; for kb in $(seq 1000 50 3200); do if runs $((kb * 1024)); then least=$kb; break; fi; done; echo "LEAST $least KB (the default is 2048)"
[ -n "$least" ] || exit 1
RUST_MIN_STACK=$(((least - 200) * 1024)) timeout 120 gdb -batch -x "$RUNNER_TEMP/frames.py" --args "$B" --exact "$T" 2>&1 | grep -v '^\[\|^warning\|^Download\|^Using\|debuginfod'
