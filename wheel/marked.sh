set -euo pipefail
T=src/components/shadcn/tooltip-wheel.test.tsx F=src/lib/wheel-leaves.ts
export NO_COLOR=1
pnpm exec vitest run $T | tee out.txt; grep -qE 'Tests +6 passed' out.txt
one() { # the line that replaces the check, the test that has to fail alone
  git checkout -q $F; sed -i "s/^    (hint.contains(marked.anchorNode).*/    $1/" $F; ! git diff --quiet $F
  { pnpm exec vitest run $T 2>&1 || true; } | tee out.txt
  grep -qE 'Tests +1 failed [|] 5 passed' out.txt && grep -qE "FAIL .*$2" out.txt
}
one 'hint.contains(marked.anchorNode)' 'stays while a mark that began on the page ends in it'
one 'marked.containsNode(hint, true)' 'closes while the whole page is marked'
echo 'BOTH OTHER WAYS FAIL THEIR ONE TEST'
