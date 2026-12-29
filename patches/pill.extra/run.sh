# The pill before and after, in light, dark and on a phone, and what the caret does. READ THE LOG.
H=$(cd "$(dirname "$0")" && pwd); cp $H/zz-chat.html .; cp $H/zz-chat.tsx src/; cp $H/pill.spec.ts e2e/stress/
sed "s/testMatch: \[[^]]*\]/testMatch: ['pill.spec.ts']/; s/viewport: {/deviceScaleFactor: 2, viewport: {/" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts; grep -q pill.spec e2e/stress/zz.config.ts || exit 1; bad=0
for v in after before; do
  if [ $v = before ]; then for f in components/ui/JumpPill.tsx components/chat/MessageList.tsx; do git show HEAD:ade/web/src/$f > src/$f; done; grep -q 'jump to latest' src/components/chat/MessageList.tsx || exit 1; fi
  WHICH=$v pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 90000 --output /tmp/w > /tmp/t.txt 2>&1 || bad=1; grep -aE "LOOK|CARET|PHONE|Error:|✓|✘|passed|failed|Expected|Received" /tmp/t.txt | grep -v ECONNREFUSED
done; exit $bad
