# The tests with the change (green), when the chat ignores the gate's list (red), and with #2668's own rule (red: says which).
B=3232f78898; T="src/lib/backend src/lib/sessions/held-calls.test.ts src/components/chat/ChatView.held-call.test.tsx src/hooks/use-conversations.test.ts"
t() { echo "=== $1"; pnpm exec vitest run $T > /tmp/t.txt 2>&1; e=$?; sed 's/\x1b\[[0-9;]*m//g' /tmp/t.txt | grep -aE "^ *(×|FAIL)|Tests |^AssertionError" | sort -u | cut -c1-170 | head -50; echo "exit $e"; }
bad=0; t "with the change"; [ $e = 0 ] || bad=1
C=src/components/chat/ChatView.tsx; U=src/hooks/use-conversations.ts; cp $C /tmp/c.tsx; cp $U /tmp/u.ts
sed -i "s/if (event.kind === 'approvals-listed') {/if (event.kind === 'approvals-listed') { return/" $C; cmp -s $C /tmp/c.tsx && { echo "NOTHING CHANGED"; exit 1; }; t "the list is ignored (has to be red)"; [ $e = 0 ] && bad=1
git show $B:ade/web/$C > $C 2>/dev/null && git show $B:ade/web/$U > $U || { git fetch -q --depth 1 https://github.com/JustYannicc/workers.git rows/link-errors && git show FETCH_HEAD:ade/web/$C > $C && git show FETCH_HEAD:ade/web/$U > $U; } || exit 1
t "#2668's rule (has to be red)"; [ $e = 0 ] && bad=1
cp /tmp/c.tsx $C; cp /tmp/u.ts $U; exit $bad
