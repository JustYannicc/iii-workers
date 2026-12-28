# The new tests with the fix (green), without all of it (which are red), and without asking the gate again.
B=f442c17101910580fb2455bf51070d26dde4e4ae; T="src/lib/backend/translate.test.ts src/lib/sessions/held-calls.test.ts src/components/chat/ChatView.held-call.test.tsx"
t() { echo "=== $1"; pnpm exec vitest run $T > /tmp/t.txt 2>&1; e=$?; sed 's/\x1b\[[0-9;]*m//g' /tmp/t.txt | grep -aE "^ *(×|✓|FAIL)|Tests |Error: " | sort -u | cut -c1-170 | head -60; echo "exit $e"; }
bad=0; t "with the fix"; [ $e = 0 ] || bad=1
git show $B:ade/web/src/components/chat/ChatView.tsx > /tmp/cv.tsx || { git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $B; git show $B:ade/web/src/components/chat/ChatView.tsx > /tmp/cv.tsx; }
cp src/components/chat/ChatView.tsx /tmp/cv-new.tsx; cp src/hooks/use-conversations.ts /tmp/uc-new.ts
cp /tmp/cv.tsx src/components/chat/ChatView.tsx; t "the gate is not asked again (has to be red)"; [ $e = 0 ] && bad=1
git show $B:ade/web/src/hooks/use-conversations.ts > src/hooks/use-conversations.ts; t "none of it (has to be red)"; [ $e = 0 ] && bad=1
cp /tmp/cv-new.tsx src/components/chat/ChatView.tsx; cp /tmp/uc-new.ts src/hooks/use-conversations.ts
exit $bad
