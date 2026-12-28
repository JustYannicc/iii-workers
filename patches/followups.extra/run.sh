# With the fix: the two burst tests 8 times. Without the CSS: the one without motion has to fail.
H=$(cd "$(dirname "$0")" && pwd); bad=0; cp $H/zz-*.spec.ts e2e/stress/; sed -E "s/testMatch: \[[^]]*\]/testMatch: ['zz-probe.spec.ts', 'zz-trace.spec.ts']/" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts
look() { pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 45000 --output /tmp/w -g "probe|true" 2>&1 | grep -aE "PAINTED|append|property|Error" | head -40 | cut -c1-220; }
C="-c e2e/stress/playwright.config.ts --timeout 45000 --output /tmp/w"
s() { sed 's/\x1b\[[0-9;]*m//g' /tmp/t.txt | grep -aE "✘|✓|^ +[0-9]+ (passed|failed)|^ +(Expected|Received)[: ]" | cut -c1-170; }
echo "== with the fix, has to pass"; pnpm exec playwright test $C transcript-window --repeat-each=8 -g "without motion either|no frame of the glide" > /tmp/t.txt 2>&1 || bad=1; s
look
(cd ../.. && git apply -R $H/css.patch) || exit 1
echo "== without the CSS, has to fail"; pnpm exec playwright test $C transcript-window --repeat-each=3 -g "without motion either" > /tmp/t.txt 2>&1 && bad=1; s; look
exit $bad
