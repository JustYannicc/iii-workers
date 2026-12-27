# Pictures and clicks of one branch in a real browser. NAME.extra/name says which test.
H=$(cd "$(dirname "$0")" && pwd); export LOOK=$(cat $H/name); mkdir -p e2e/zz; cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; cp $H/look.spec.ts e2e/zz/look.spec.ts
sed "s/testMatch: \[[^]]*\]/testMatch: ['look.spec.ts']/; s#new URL('../..'#new URL('../..'#; s/browserName: 'chromium'/browserName: (process.env.B ?? 'chromium') as 'chromium'/" e2e/stress/playwright.config.ts > e2e/zz/config.ts; bad=0
for B in $(cat $H/browsers 2>/dev/null || echo chromium); do B=$B pnpm exec playwright test -c e2e/zz/config.ts --timeout 90000 --output /tmp/o || bad=1; done; exit $bad
