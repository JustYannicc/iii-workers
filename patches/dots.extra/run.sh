# The dots of chats at work, before and after, in percent of one core, in turns on one machine; and pictures at the same moments. READ THE LOG.
H=$(cd "$(dirname "$0")" && pwd); C=src/components/ui/dot-matrix.css; cp $H/zz-marks.html .; cp $H/zz-marks.tsx src/; cp $H/zz-marks.spec.ts e2e/stress/; cp $C /tmp/after.css
git show HEAD:ade/web/$C > /tmp/before.css && grep -q dm-hot /tmp/before.css && ! grep -q dm-hot /tmp/after.css || { echo "WRONG VERSIONS"; exit 1; }
sed "s/testMatch: \[[^]]*\]/testMatch: ['zz-marks.spec.ts']/" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts; grep -q zz-marks e2e/stress/zz.config.ts || exit 1; bad=0
echo "=== the test, after and before"; pnpm exec vitest run src/components/ui/dot-matrix.test.ts 2>&1 | grep -aE "Tests " || true; cp /tmp/before.css $C; pnpm exec vitest run src/components/ui/dot-matrix.test.ts 2>&1 | grep -aE "Tests |AssertionError"
for v in before after before after; do cp /tmp/$v.css $C; WHICH=$v pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 300000 --output /tmp/w > /tmp/t.txt 2>&1 || bad=1; grep -aE "COST|Error:|failed" /tmp/t.txt | grep -v ECONNREFUSED; done; exit $bad
