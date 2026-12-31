#!/bin/bash
# cut.sh CANDIDATE EARLIER: what stands in Ledger when a writer ends between the last piece of an answer and the COMMIT of its booking,
# and how long that moment is, in both releases on this one machine. Made-up data and a disposable PostgreSQL only.
# It prints only figures, kinds of records and how often. Whatever else a process says goes to a file that is not shown.
set -euo pipefail
candidate=$1 earlier=$2 hidden=$(mktemp -d)
export QUIET=1 III_URL=ws://127.0.0.1:9 III_ENGINE_WS_URL=ws://127.0.0.1:9
one() { # one RELEASE FOLDER ROLE [VAR=value ...]
  local name=$1 folder=$2 role=$3; shift 3
  (cd "$folder/workers/gateway" && env NAME="$name" ROLE="$role" "$@" node tests/zz-cut.ts 2>>"$hidden/$name.err") ||
    { echo "NOT MEASURED: $name, $role $*, exit $?, lines not shown: $(wc -l <"$hidden/$name.err")"; return 1; }
}
new() { one candidate "$candidate" "$@"; }
old() { one a39aeb6751 "$earlier" "$@"; }

echo "Controls first. If one fails, nothing is measured."
new controls
old controls

echo "The moment from the last piece to the COMMIT, ten requests a second, each release by itself, in turns."
for lag in 0 8; do
  for round in 1 2 3; do
    if ((round % 2)); then order="new old"; else order="old new"; fi
    for which in $order; do "$which" moment LAG="$lag" SECONDS=25; done
  done
done

echo "The writer ended at each place, twenty times."
new parent TRIES=20
old parent TRIES=20
echo "All of it measured."
