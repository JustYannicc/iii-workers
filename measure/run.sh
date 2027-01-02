#!/bin/bash
# run.sh PROGRAM TEST: 12 rounds, eight at once, on a machine that is busy besides.
for i in 1 2 3 4; do (while :; do :; done) & busy+=($!); done
L=$(mktemp -d)
for lane in 1 2 3 4 5 6 7 8; do (for i in $(seq 12); do timeout 120 "$1" --exact "$2" --nocapture > "$L/$lane-$i" 2>&1; echo $? > "$L/$lane-$i.exit"; done) & lanes+=($!); done
wait "${lanes[@]}"; kill "${busy[@]}"
echo "RESULT $2: green $(grep -lx 0 "$L"/*.exit | wc -l) of $(ls "$L"/*.exit | wc -l)"
grep -hE "MEASURED|never became|was refused|stayed connected|not version|never served|left:|right:|timed out" "$L"/?-* | sed -E 's/after [0-9.]+(µs|ms)/after \1/; s/[0-9a-f]{8}-[0-9a-f-]{27}/ID/g' | sort | uniq -c | sort -rn | head -20
grep -ohE "true, served after [0-9.]+(µs|ms|s)" "$L"/?-* | sort | uniq -c | head -40
