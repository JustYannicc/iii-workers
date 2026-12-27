#!/bin/bash
# One page of the voice worker in iii's released console, with a made-up voice. WHAT: words, player, settings, mic or rec.
set -uo pipefail
T=$(cd "$(dirname "$0")" && pwd); tree=$PWD; dist=$tree/voice/ui/dist
export SUFFIX=-voice; trap '"$T/scratch" reset' EXIT
"$T/scratch" up || { tail -60 ~/.t3/scratch/chat-scratch/*/compose.log; exit 1; }
. ~/.t3/scratch/chat-scratch/"$(basename "$tree")"-voice/ports
export SDK=$(ls -d "$tree"/node_modules/.pnpm/iii-sdk@*/node_modules/iii-sdk/dist/index.mjs | tail -1) PLAYWRIGHT=$tree/ade/web/node_modules/@playwright/test/index.mjs
declare -A page=([words]=- [mic]=- [rec]=- [player]=- [settings]=-); page[$WHAT]=$dist
if [ "$WHAT" = rec ]; then
  # Its console too, from source, before the same engine.
  (cd ade/web && node scripts/generate-vendor-shims.mjs > /dev/null && III_ENGINE_URL=ws://127.0.0.1:$ENGINE_PORT III_CONSOLE_URL=http://127.0.0.1:$CONSOLE_PORT exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$WEB_PORT" --strictPort > /tmp/web.log 2>&1) &
  for _ in $(seq 120); do curl -sf -o /dev/null "http://127.0.0.1:$WEB_PORT/" && break; sleep 0.5; done
fi
mkdir -p pics
timeout 900 node "$T/voice.mjs" "http://127.0.0.1:$CONSOLE_PORT/" "ws://127.0.0.1:$ENGINE_PORT" "$tree/pics" "${page[words]}" "${page[mic]}" "${page[rec]}" "http://127.0.0.1:$WEB_PORT/" "${page[player]}" "${page[settings]}"; code=$?
[ "$WHAT" != rec ] || [ $code = 0 ] || tail -20 /tmp/web.log
exit $code
