#!/usr/bin/env bash
# This script runs in the trial image on a hosted runner.
set -euo pipefail
export III_ENGINE_WS_URL=ws://127.0.0.1:9 III_URL=ws://127.0.0.1:9 III_ENGINE_URL=ws://127.0.0.1:9
case "$2" in
  droid) exe=/trial/node_modules/.bin/droid ;;
  grok) exe=/trial/grok ;;
  *) exit 2 ;;
esac
if [[ "$1" == install ]]; then
  if [[ "$2" == droid ]]; then
    npm install --prefix /trial --include=optional --ignore-scripts --no-audit --no-fund @factory/cli@1.44.1
  else
    base=https://x.ai/cli/unified/agent-host-2.0.31-linux-x86_64
    curl -fsSL --retry 3 "$base" -o "$exe"
    sum=$(curl -fsSL --retry 3 "$base.sha256" | cut -d' ' -f1)
    [[ "$sum" =~ ^[0-9a-fA-F]{64}$ ]]
    echo "$sum  $exe" | sha256sum -c -
    chmod 755 "$exe"
  fi
  test -x "$exe"
  exit
fi
[[ "$1" == turn ]]
# No external interface, even while the executable reports its version.
[[ "$(ls /sys/class/net)" == lo ]]
work=$(mktemp -d)
cd "$work"
status=0
timeout 120 strace -f -qq -e trace=connect,sendto,sendmsg,sendmmsg -s 0 -o trace python3 /trial/one-turn.py "$2" "$exe" || status=$?
if [[ "$2" == grok ]]; then python3 /trial/check-network.py trace; fi
exit "$status"
