#!/usr/bin/env bash
set -euo pipefail
export III_URL=ws://127.0.0.1:9 III_ENGINE_WS_URL=ws://127.0.0.1:9 III_ENGINE_URL=ws://127.0.0.1:9
export HOME="$PWD" TMPDIR="$PWD/tmp" PATH="/trial/bin:$PATH" USER=ubuntu
mkdir -p traces tmp
export REAL_AGENT=grok TOLD_GATEWAY_KEY=test-gateway-only ACP_TEST_PATIENCE_S=120
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_STATE_HOME="$HOME/.local/state" XDG_CACHE_HOME="$HOME/.cache"
target=gateway::profiles::gateway_profile
/trial-test/real_agents --ignored --exact "$target" --list | grep -Fx "$target: test"
status=0
timeout 540 /trial-test/real_agents --ignored --exact "$target" --nocapture || status=$?
python3 /trial/check-children.py
exit "$status"
