#!/usr/bin/env bash
# The tests of moving a chat, on the code and on the code broken on purpose; each must fail. The files are put back.
cd ade/web || exit 2
S=src/components/sidebar; T=$S/ConversationSidebar.move-project.test.tsx
trap 'git checkout -q -- $S' EXIT
bad=0
run() { want=$1; if node node_modules/vitest/vitest.mjs run --maxWorkers=1 "$T" > /tmp/out.txt 2>&1; then got=green; else got=red; fi; grep -E '^ *Tests |FAIL' /tmp/out.txt | sort -u | cut -c1-170; echo "$got, wanted $want"; [ $got = $want ] || { bad=1; tail -60 /tmp/out.txt; }; }
mutate() { git checkout -q -- $S; python3 - "$@" <<'P'
import sys
p,a,b=sys.argv[1:]; s=open(p).read(); assert s.count(a)>=1,a; open(p,'w').write(s.replace(a,b,1))
P
}
echo "== as it is"; run green
D=$S/groups/use-group-drag.ts; L=$S/groups/use-list-groups.tsx; M=$S/projects/use-project-moves.tsx; X=$S/projects/MoveToProjectDialog.tsx
echo "== its own project counts as another"; mutate $D "place && place !== drag.project" "place"; run red
echo "== it stays in its group"; mutate $L "if (grouped) actions?.leave(id, false, partOf)" ""; run red
echo "== two undos for one drop"; mutate $L 'const partOf = grouped ? `drop:${id}:${to}` : undefined' "const partOf = undefined"; run red
echo "== a drop that failed says nothing"; mutate $L 'tellListFailure(`The chat was not moved: ${error}`)' "return"; run red
echo "== the undo of a failed move stays"; mutate $M "if (result.error !== undefined) takeBack()" ""; run red
echo "== an undo from anywhere"; mutate $M "if (now !== to) {" "if (false) {"; run red
echo "== accents count"; mutate $X ".replace(/\\p{Diacritic}/gu, '')" ""; run red
echo "== Enter takes the first of several"; mutate $X "offered.length + (none ? 1 : 0) === 1" "offered.length > 0"; run red
echo "== No project is no place"; mutate $S/ConversationSidebar.tsx "noProject ? projectPlace(NO_PROJECT) : undefined" "undefined"; run red
exit $bad
