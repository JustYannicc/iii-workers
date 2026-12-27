#!/bin/bash
# In the checkout: run.sh against the made-up model. Right answers must pass, "nothing" to everything must fail for a lost finding.
set -uo pipefail
bin="$(cargo test --locked --manifest-path cron/Cargo.toml --test quiet_prompt --no-run --message-format=json | jq -er 'select(.reason == "compiler-artifact" and .target.name == "quiet_prompt" and .profile.test) | .executable')" || exit 1
export QUIET_PROMPT_BIN=$bin ANTHROPIC_API_KEY=made-up
go() { PORT=$1 node ../fake-model.mjs $2 > ../fake-$1.log & local f=$!; sleep 1; QUIET_API_URL=http://127.0.0.1:$1/v1/messages cron/tests/quiet_prompt/run.sh 2>&1 | tee ../said-$1.log; local r=${PIPESTATUS[0]}; kill $f; echo "calls: $(wc -l < ../fake-$1.log)"; return $r; }
go 18081 right || { echo "WRONG: red with right answers"; exit 1; }
grep -q '30 of 30 were quiet, 0 of 60 looked further, 0 of 30 findings were lost' ../said-18081.log || { echo "WRONG count"; exit 1; }
if go 18082 always; then echo "WRONG: green although findings were lost"; exit 1; fi
grep -q '30 of 30 were quiet, 0 of 60 looked further, 30 of 30 findings were lost' ../said-18082.log || { echo "WRONG: red for another reason"; exit 1; }
if go 18083 cut; then echo "WRONG: green although findings were cut off"; exit 1; fi
grep -q 'NOT ANSWERED a red build' ../said-18083.log && grep -q 'It says nothing' ../said-18083.log || { echo "WRONG: red for another reason"; exit 1; }
echo "ALL RIGHT"
