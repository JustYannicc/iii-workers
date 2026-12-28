# Tab stuck in Safari's engine: does the page itself still run? 60 rounds on iii main. Says only: READ THE LOG.
H=$(cd "$(dirname "$0")" && pwd); cd ../..
for v in main:f442c17101910580fb2455bf51070d26dde4e4ae; do
  echo "=== ${v%%:*} ${v#*:}"
  git fetch -q --depth 1 https://github.com/JustYannicc/workers.git ${v#*:} && git checkout -qf FETCH_HEAD && [ "$(git rev-parse HEAD)" = "${v#*:}" ] || { echo "NOT CHECKED OUT"; exit 1; }
  pnpm install --frozen-lockfile --ignore-scripts > /tmp/i.txt 2>&1 || { tail -5 /tmp/i.txt; exit 1; }
  cp $H/zz-tab.spec.ts $H/lists.vite.config.ts ade/web/e2e/stress/; sed "s/testMatch: \[[^]]*\]/testMatch: ['zz-tab.spec.ts']/" $H/lists.config.ts > ade/web/e2e/stress/zz.config.ts
  (cd ade/web; pnpm exec playwright test -c e2e/stress/zz.config.ts --project=webkit --timeout 90000 --output /tmp/w > /tmp/t.txt 2>&1; sed 's/\x1b\[[0-9;]*m//g' /tmp/t.txt | grep -aE "HUNG|beats of|Error:|^ +[0-9]+ (passed|failed)" | cut -c1-700 | head -30; echo "fine: $(grep -ac 'fine round' /tmp/t.txt), stuck: $(grep -ac 'HUNG round' /tmp/t.txt)")
done; exit 0
