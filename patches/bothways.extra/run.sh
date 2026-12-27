# The rows of a turn that just ended stay for one draw in two ways. Breaking one alone changes nothing, breaking both has to be noticed.
F=src/components/chat/use-folds.ts; cp $F /tmp/f.ts; bad=0
t() { pnpm exec vitest run --maxWorkers=4 src/components/chat/MessageList.turn-folds src/components/chat/turn-folds 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -aE "^ +× |  Tests "; return ${PIPESTATUS[0]}; }
one() { sed -i 's/chosen.get(key) ?? ended.has(key)/chosen.get(key) ?? false/' $F; }
two() { sed -i 's/ended.get(key) !== false/ended !== undefined/' $F; }
echo "== as it is"; t || bad=1
one; cmp -s $F /tmp/f.ts && bad=1; echo "== the old way broken"; t; cp /tmp/f.ts $F
two; cmp -s $F /tmp/f.ts && bad=1; echo "== the new way broken"; t; cp /tmp/f.ts $F
one; two; echo "== both broken: has to be red"; t && bad=1; cp /tmp/f.ts $F
exit $bad
