#!/usr/bin/env bash
set -euo pipefail
export III_ENGINE_WS_URL=ws://127.0.0.1:9 III_URL=ws://127.0.0.1:9 III_ENGINE_URL=ws://127.0.0.1:9
if [[ "$1" == install ]]; then
  base=https://x.ai/cli/unified/agent-host-2.0.31-linux-x86_64
  curl -fsSL --retry 3 "$base" -o grok
  sum=096dcc26c625c745dc045761b5ca3025c2c95b954f049af1de4b4af6ec6287fc
  [[ "$sum" =~ ^[0-9a-fA-F]{64}$ ]]
  echo "$sum  grok" | sha256sum -c -
  chmod 755 grok
  exit
fi
[[ "$(ls /sys/class/net)" == lo ]]
work=$(mktemp -d)
cd "$work"
if [[ "$1" == profile ]]; then exec bash /trial/profile.sh; fi
status=0
timeout 120 strace -f -qq -e trace=connect,sendto,sendmsg,sendmmsg -s 0 -o trace python3 -u /trial/one-turn.py "$@" || status=$?
python3 /trial/check-network.py trace
exit "$status"
