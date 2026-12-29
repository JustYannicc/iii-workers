# Tags in a reply before and after, light, dark and at phone width; the fold by mouse, by key and while it is written. READ THE LOG.
H=$(cd "$(dirname "$0")" && pwd); cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; cp $H/look.spec.ts e2e/stress/zz-look.spec.ts
sed "s/testMatch: \[[^]]*\]/testMatch: ['zz-look.spec.ts']/; s/viewport: {/deviceScaleFactor: 2, viewport: {/" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts; grep -q zz-look e2e/stress/zz.config.ts || exit 1; bad=0
for v in after before; do
  if [ $v = before ]; then git show HEAD:ade/web/src/lib/markdown.tsx > src/lib/markdown.tsx; ! grep -q rehypeTags src/lib/markdown.tsx || exit 1; fi
  WHICH=$v pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 60000 --output /tmp/w > /tmp/t.txt 2>&1 || bad=1; grep -aE "Error:|✓|✘|passed|failed|Expected|Received" /tmp/t.txt | grep -v ECONNREFUSED
done; exit $bad
