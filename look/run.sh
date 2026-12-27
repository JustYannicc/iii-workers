#!/bin/bash
# run.sh CHECKOUT SCRIPT: one look, on an engine, ports and a home of its own.
W=$(cd "$(dirname "$0")" && pwd); export TREE=$1; mkdir -p $W/shots; cd "$TREE" || exit 1
D=$HOME/chat-scratch/$(basename "$TREE"); N=ade/web/node_modules/.look.mjs
trap 'cp $D/*.log $W/shots/ 2>/dev/null; $W/scratch reset' EXIT
$W/scratch up || exit 1
. $D/ports
python3 $W/scene.py & scene=$!
$W/scratch web cron || exit 1
wait $scene || exit 1
cp $W/$2 $N; timeout 600 node $N http://localhost:$WEB_PORT/ http://127.0.0.1:$CONSOLE_PORT/ $W
