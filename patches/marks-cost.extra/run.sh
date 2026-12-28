# What the "at work" marks cost in processor time (percent of one core), on iii's main. Says only: READ THE LOG.
H=$(cd "$(dirname "$0")" && pwd); cp $H/zz-marks.html .; cp $H/zz-marks.tsx src/; cp $H/zz-marks.spec.ts e2e/stress/
sed "s/testMatch: \[[^]]*\]/testMatch: ['zz-marks.spec.ts']/" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts; grep -q zz-marks e2e/stress/zz.config.ts || exit 1; nproc
pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 400000 --output /tmp/w > /tmp/t.txt 2>&1; e=$?; grep -aE "COST|Error|passed|failed" /tmp/t.txt | grep -v ECONNREFUSED; exit $e
