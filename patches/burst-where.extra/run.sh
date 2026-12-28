# The same burst test (from c575f91545) on iii's main, Monday's console and Thursday's console, one after another on one machine. Says only.
H=$(cd "$(dirname "$0")" && pwd); cd ../..
for v in main:f442c17101910580fb2455bf51070d26dde4e4ae monday:e2807a8a919b05b29ba562dfd3975da0a0deb80a thursday:4280e89e1a080ff696f47358515d155f0c06ab7a; do
  echo "=== ${v%%:*} ${v#*:}"
  git fetch -q --depth 1 https://github.com/JustYannicc/workers.git ${v#*:} && git checkout -qf FETCH_HEAD && [ "$(git rev-parse HEAD)" = "${v#*:}" ] || { echo "NOT CHECKED OUT"; exit 1; }
  pnpm install --frozen-lockfile --ignore-scripts > /tmp/i.txt 2>&1 || { tail -5 /tmp/i.txt; exit 1; }
  cp $H/burst.spec.ts ade/web/e2e/stress/zz-burst.spec.ts; cp $H/zz-trace.spec.ts ade/web/e2e/stress/
  sed -E "s/testMatch: \[[^]]*\]/testMatch: ['zz-burst.spec.ts', 'zz-trace.spec.ts']/" ade/web/e2e/stress/playwright.config.ts > ade/web/e2e/stress/zz.config.ts; grep -q zz-burst ade/web/e2e/stress/zz.config.ts || { echo "NO CONFIG"; exit 1; }
  (cd ade/web; pnpm exec playwright test -c e2e/stress/zz.config.ts zz-burst --timeout 45000 --output /tmp/w --repeat-each=4 -g "without motion either|no frame of the glide|covered during the glide" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -aE "✘|✓|^ +[0-9]+ (passed|failed)|^ +(Expected|Received)[: ]|Error:" | cut -c1-170
   echo "--- the frames without motion"; pnpm exec playwright test -c e2e/stress/zz.config.ts zz-trace --timeout 45000 --output /tmp/w -g true 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -aE "PAINTED|append|Error" | head -40 | cut -c1-200
   echo "--- with the list's heights without a transition"; printf '\n.chat-message-stack,\n.chat-message-stack > [data-transcript-spacer] {\n  transition-property: none;\n}\n' >> src/components/chat/conversation-design.css
   pnpm exec playwright test -c e2e/stress/zz.config.ts zz-burst --timeout 45000 --output /tmp/w --repeat-each=4 -g "without motion either" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -aE "✘|✓|^ +[0-9]+ (passed|failed)|^ +(Expected|Received)[: ]" | cut -c1-170)
done; exit 0
