#!/bin/bash
# run.sh SCRIPT.mjs   from an ade/web that has this folder as look-list/
export III_ENGINE_WS_URL=ws://127.0.0.1:9 III_URL=ws://127.0.0.1:9 III_TELEMETRY_ENABLED=false
node node_modules/vite/bin/vite.js --config look-list/vite.config.ts > /tmp/n18-vite.log 2>&1 & V=$!
trap 'kill $V' EXIT
for i in $(seq 60); do curl -sf http://127.0.0.1:4199/look-list/index.html > /dev/null && break; sleep 0.5; done
mkdir -p "$SHOTS"; timeout 150 node look-list/"$1"; c=$?; [ $c = 0 ] || tail -5 /tmp/n18-vite.log; exit $c
