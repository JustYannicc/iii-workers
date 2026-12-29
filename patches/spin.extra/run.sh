# What a running call's spinner and text sweep cost, in percent of one core. READ THE LOG. Changes nothing; the patch is only a carrier.
H=$(cd "$(dirname "$0")" && pwd); cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; cp $H/spin.spec.ts e2e/stress/zz-spin.spec.ts
sed "s/testMatch: \[[^]]*\]/testMatch: ['zz-spin.spec.ts']/" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts; grep -q zz-spin e2e/stress/zz.config.ts || exit 1
pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 500000 --output /tmp/w > /tmp/t.txt 2>&1; e=$?; grep -aE "COST|Error:|passed|failed" /tmp/t.txt | grep -v ECONNREFUSED; exit $e
