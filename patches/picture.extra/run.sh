# The copied picture against the page, light, dark, at phone width and a wide table, and the test that goes along. READ THE LOG and look at the pictures.
H=$(cd "$(dirname "$0")" && pwd); cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; cp $H/pic.spec.ts e2e/stress/zz-pic.spec.ts
perl -0pe "s/testMatch: \[.*?\]/testMatch: ['zz-pic.spec.ts', 'table-picture.spec.ts']/s" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts; grep -q "zz-pic.spec.ts', 'table-picture" e2e/stress/zz.config.ts || exit 1
pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 90000 --output /tmp/w > /tmp/t.txt 2>&1; e=$?; grep -aE "PICTURE|Error:|✓|✘|passed|failed|Expected|Received" /tmp/t.txt | grep -v ECONNREFUSED; exit $e
