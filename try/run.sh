#!/bin/bash
# bash run.sh BROWSER [PORT], in ade/web of the commit under test; the files of this folder are beside this script.
D=$(cd "$(dirname "$0")" && pwd); B=$1; P=${2:-4179}; mkdir -p try-shots
export III_ENGINE_URL=ws://127.0.0.1:9 III_CONSOLE_URL=http://127.0.0.1:9 III_ENGINE_WS_URL=ws://127.0.0.1:9 III_URL=ws://127.0.0.1:9
cp $D/page.tsx src/n5-try.tsx; cp $D/try.html $D/vite.try.ts .; cp $D/try.mjs n5-try.mjs
[ -d dist-try ] || node node_modules/vite/bin/vite.js build --config vite.try.ts 2>&1 | tail -5
node node_modules/vite/bin/vite.js preview --config vite.try.ts --host 127.0.0.1 --port $P --strictPort > preview.log 2>&1 & S=$!
for _ in $(seq 60); do curl -sf -o /dev/null http://127.0.0.1:$P/try.html && break; sleep .5; done
node n5-try.mjs http://127.0.0.1:$P/try.html $B try-shots; r=$?; kill $S
rm -rf src/n5-try.tsx try.html vite.try.ts n5-try.mjs preview.log; exit $r
