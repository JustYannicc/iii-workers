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
echo "== it stays in its group"; mutate $L "else if (kind && !undone)" "else if (false)"; run red
echo "== two undos for one drop"; mutate $L "leave(id, false, { kind," "leave(id, false, { kind: 'x',"; run red
echo "== out of its group though taken back"; mutate $L "else if (kind && !undone)" "else if (kind)"; run red
echo "== a kept side chat into a group"; mutate $D "at?.startsWith(GROUP) && !drag.mayJoin" "false"; run red
echo "== a drag nobody ended goes on"; mutate $D "window.addEventListener('pointerdown', reset, true)" ""; run red
echo "== Undo takes the focus from the dialog"; mutate $M "summary: (count) =>" "focus: true, summary: (count) =>"; run red
echo "== archived projects are offered"; mutate $M "!archived(project.id)" "true"; run red
H=src/hooks/use-conversations.ts; T=src/hooks/use-conversations.meta.test.tsx
trap 'git checkout -q -- $S $H' EXIT
echo "== moves side by side"; mutate $H "inProjectTurn(id, () => assignProject([id], projectId))" "assignProject([id], projectId)"; run red
echo "== a failed move puts it back though it was moved since"; git checkout -q -- $H; mutate $H "moves.waiting === 1 && find()?.projectId === projectId" "true"; run red
echo "== back to where it never was"; git checkout -q -- $H; mutate $H "moves.settled = projectId" ""; run red
git checkout -q -- $H; T=$S/ConversationSidebar.move-project.test.tsx
echo "== a drop that failed says nothing"; mutate $L 'tellListFailure(`The chat was not moved: ${error}`)' "return"; run red
echo "== the undo of a failed move stays"; mutate $M "if (result.error !== undefined) takeBack()" ""; run red
echo "== an undo from anywhere"; mutate $M "if (now !== to) {" "if (false) {"; run red
echo "== accents count"; mutate $X ".replace(/\\p{Diacritic}/gu, '')" ""; run red
echo "== Enter takes the first of several"; mutate $X "offered.length + (none ? 1 : 0) === 1" "offered.length > 0"; run red
echo "== No project is no place"; mutate $S/ConversationSidebar.tsx "noProject ? projectPlace(NO_PROJECT) : undefined" "undefined"; run red
exit $bad
