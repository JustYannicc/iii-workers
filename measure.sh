#!/bin/bash
# In browser/ of the profiles commit. The commit it is based on stands beside it; both get the same machine, in turns.
set -e -o pipefail
BASE=ea21885890c1b3df562394b620a72c7cf10d399a; T=live_frames_keep_flowing_across_tabs; HERE=$PWD; TOP=$(git rev-parse --show-toplevel)
git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $BASE; git worktree add -q --detach $TOP/../before FETCH_HEAD; THERE=$(realpath $TOP/../before)/browser
for d in ui native-ui; do mkdir -p $THERE/$d/dist; cp -r $HERE/$d/dist/. $THERE/$d/dist/; done
for d in $HERE $THERE; do python3 /tmp/count.py $d/tests/integration.rs; (cd $d; cargo test --locked --test integration --no-run); done
run() { local name=$1 dir=$2 how=$3; shift 3; local out; out=$(cd $dir; timeout 400 cargo test --locked --test integration "$@" -- --nocapture 2>&1 || true); echo "COUNT $name $how $(echo "$out" | grep -oE 'FRAMES (alone|beside) [0-9]+' | sort -u | tr '\n' ' ')"; }
for i in 1 2 3 4 5 6 7 8; do run before $THERE by-itself $T; run profiles $HERE by-itself $T; done
for i in 1 2 3; do run before $THERE whole-suite; run profiles $HERE whole-suite; done
