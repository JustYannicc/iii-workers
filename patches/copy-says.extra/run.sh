# The traces' package: its tests and types with the change.
cd ../../packages/traces-ui; bad=0; pnpm exec vitest run > /tmp/t.txt 2>&1 || bad=1; sed 's/\x1b\[[0-9;]*m//g' /tmp/t.txt | grep -aE "FAIL|Tests |Test Files|^Error" | sort -u | head -20; pnpm exec tsc --noEmit -p tsconfig.json | head -5; [ ${PIPESTATUS[0]} = 0 ] || bad=1; exit $bad
