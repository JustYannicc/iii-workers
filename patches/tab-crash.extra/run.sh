# Where the page's process dies when Tab walks through the list in Safari's engine, on iii's main. Says only: READ THE LOG.
H=$(cd "$(dirname "$0")" && pwd); (apt-get update -qq && apt-get install -y -qq gdb procps) > /tmp/a.txt 2>&1 || tail -3 /tmp/a.txt; gdb --version | head -1
cp $H/zz-tab.spec.ts $H/lists.vite.config.ts e2e/stress/; sed "s/testMatch: \[[^]]*\]/testMatch: ['zz-tab.spec.ts']/" $H/lists.config.ts > e2e/stress/zz.config.ts
timeout 1900 pnpm exec playwright test -c e2e/stress/zz.config.ts --project=webkit --workers=1 --timeout 240000 --output /tmp/w > /tmp/t.txt 2>&1
echo "fine $(grep -c '^fine' /tmp/t.txt), died $(grep -c '^DIED' /tmp/t.txt)"; grep -aE "^DIED|^STACK|Error:|[0-9]+ (passed|failed)" /tmp/t.txt | grep -v ECONNREFUSED | head -400; exit 0
