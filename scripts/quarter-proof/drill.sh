#!/bin/bash
# drill.sh FILE SECONDS [midnight]: one database drill whose clock reaches a quarter's end SECONDS after the start.
set -u
D=$(mktemp -d); mkdir "$D/bin"; node=$(node -p process.execPath)
now=$(date +%s%3N); step=900000; [ "${3:-}" = midnight ] && step=86400000
shift_ns=$(( ((now / step + 1) * step - $2 * 1000 - now) * 1000000 ))
for b in $(ls /usr/lib/postgresql/18/bin); do printf '#!/bin/bash\nexport SHIFT_NS=%s LD_PRELOAD=%s\nexec %s "$@"\n' $shift_ns "$CLOCK" "/usr/lib/postgresql/18/bin/$b" > "$D/bin/$b"; done
printf '#!/bin/bash\nexport SHIFT_NS=%s LD_PRELOAD=%s\nexec %s "$@"\n' $shift_ns "$CLOCK" "$node" > "$D/bin/node"
chmod +x "$D"/bin/*; echo "process.execPath='$D/bin/node';" > "$D/pre.mjs"
b=$SECONDS; MANAGED_PG_BIN=$D/bin timeout 170 "$D/bin/node" --import "$D/pre.mjs" "$1" > "$D/log" 2>&1; c=$?
echo "DRILL $(basename "$1") quarter ends after $2 s ${3:-}: exit $c in $((SECONDS-b)) s | $(grep -m1 -E "^\+ '|Error" "$D/log" | cut -c1-110) | $(grep -E '^(capture|check|writer|Disconnect|Restored|Complete|Legacy)' "$D/log" | tail -1 | cut -c1-80) | $(grep -m1 -oE 'at drill .*:[0-9]+:|restore-[a-z]+.ts:[0-9]+:|setup-[a-z]+.ts:[0-9]+:' "$D/log" | grep -oE '[a-z-]+.ts:[0-9]+' | tail -1)"
[ $c -eq 0 ] || { echo "--- end of its log"; tail -25 "$D/log"; }
rm -rf "$D"; exit $c
