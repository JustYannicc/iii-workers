#!/bin/bash
# faults.sh: each fault put into the worker, then the race test of main and of the change, 10 runs alone and 20 four at a time.
set -uo pipefail
RACE=a_run_that_ends_while_its_observer_is_added_reaches_it_once
LATE=a_run_observer_gets_its_ended_run_replayed_and_others_get_nothing
bin() { cargo test --locked --all-features --test run_completed --no-run 2> build.txt || { tail -60 build.txt >&2; exit 1; }; echo "$PWD/$(grep -oE 'target/debug/deps/run_completed-[0-9a-f]+' build.txt | tail -1)"; }
count() { # label, binary, test: red for a missing event and red for MAX_FIRES are told apart
  local O; O=$(mktemp -d); one() { "$1" --exact "$2" --nocapture > "$3" 2>&1; echo $? > "$3.code"; }
  for i in $(seq 10); do one "$2" "$3" "$O/alone-$i"; done
  for r in 1 2 3 4 5; do for k in 1 2 3 4; do one "$2" "$3" "$O/four-$r-$k" & done; wait; done
  for how in alone four; do local g=0 m=0 o=0
    for c in "$O"/$how-*.code; do t=${c%.code}; grep -q skipping "$t" && { echo skipped; exit 1; }
      if [ "$(cat "$c")" = 0 ]; then g=$((g+1)); elif grep -q MAX_FIRES "$t"; then m=$((m+1)); else o=$((o+1)); fi; done
    echo "COUNT $1, $how: $g green, $o red for the fault, $m red with MAX_FIRES"; done
  echo "$(cat "$O"/alone-*.code | grep -vc '^0$')" > last-alone-red
  grep -hE "every run's end: received|the replay: received" "$O"/* | cut -c1-90 | sort | uniq -c | head -3; }
swap() { python3 - "$1" "$2" <<'P'
import sys
p='src/events.rs'; s=open(p).read(); a,b=sys.argv[1:]; assert s.count(a)==1,(a,s.count(a)); open(p,'w').write(s.replace(a,b))
P
}
red=0
for fault in live replay; do
  git checkout -q $COMMIT -- src/events.rs
  if [ $fault = live ]; then swap 'if !events.observed_for(ON_RUN_COMPLETED_FN, &call) {' 'if events.observed_for(ON_RUN_COMPLETED_FN, &call) || true {'
  else swap 'tokio::spawn(replay(deps, obs, run_id));' 'drop((deps, obs, run_id));'; fi
  for version in main change; do
    [ $version = main ] && git checkout -q $BASE -- tests/run_completed.rs || git checkout -q $COMMIT -- tests/run_completed.rs
    B=$(bin) || exit 1; count "no $fault event, test of $version" "$B" $RACE
    [ $fault = live ] && [ $version = change ] && [ "$(cat last-alone-red)" != 10 ] && red=1
  done
  [ $fault = replay ] && { count "no replay, the test of late observers" "$B" $LATE; [ "$(cat last-alone-red)" = 10 ] || red=1; }
done
exit $red
