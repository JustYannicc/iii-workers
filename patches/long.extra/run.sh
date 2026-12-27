H=$(cd "$(dirname "$0")" && pwd); mkdir -p e2e/zz; cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; cp $H/long.spec.ts e2e/zz/
sed "s/testMatch: \[[^]]*\]/testMatch: ['long.spec.ts']/" e2e/stress/playwright.config.ts > e2e/zz/config.ts
pnpm exec playwright test -c e2e/zz/config.ts --timeout 120000 --output /tmp/o
