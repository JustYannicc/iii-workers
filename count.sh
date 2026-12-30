#!/bin/bash
# count.sh NAME: 40 runs of the one test alone, then 40 more, four at a time. Prints each red run's message and the counts.
set -uo pipefail
T=a_run_that_ends_while_its_observer_is_added_reaches_it_once
cargo test --locked --all-features --test run_completed --no-run 2> build.txt || { tail -60 build.txt; exit 1; }
BIN=$(grep -oE 'target/debug/deps/run_completed-[0-9a-f]+' build.txt | tail -1); test -x "$BIN" || { cat build.txt; exit 1; }
O=$(mktemp -d); one() { "$BIN" --exact $T --nocapture > "$O/$1.txt" 2>&1; echo $? > "$O/$1.code"; }
for i in $(seq 40); do one "alone-$i"; done
for r in $(seq 10); do for k in 1 2 3 4; do one "four-$r-$k" & done; wait; done
for how in alone four; do
  green=0; red=0; other=0
  for c in "$O"/$how-*.code; do t=${c%.code}.txt
    if [ "$(cat "$c")" = 0 ] && grep -q '1 passed' "$t" && ! grep -q skipping "$t"; then green=$((green+1));
    elif grep -q MAX_FIRES "$t"; then red=$((red+1)); else other=$((other+1)); tail -20 "$t"; fi
  done
  echo "COUNT $1, $how: $green green, $red red with MAX_FIRES, $other red with something else"
done
grep -hE "panicked at|MAX_FIRES" "$O"/*.txt | sort | uniq -c | sort -rn | head -8
[ "$(cat "$O"/*.code | sort -u)" = 0 ]
