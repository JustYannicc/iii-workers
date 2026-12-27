# The new test without the fix: exactly the strict mode case has to fail.
T=src/components/chat/Message.composer-handoff.test.tsx
sed -i "/const done = () => {/,/^    }/{/data-forming/d}" src/components/chat/Message.tsx; git diff --stat
pnpm exec vitest run $T 2>&1 | tee /tmp/out.txt; grep -qE "Tests +1 failed \| 1 passed" /tmp/out.txt && grep -q "× .*keeps its fill when the effect ends" /tmp/out.txt && echo "red without the fix, as it should be"
