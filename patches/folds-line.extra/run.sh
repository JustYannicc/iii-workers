H=$(cd "$(dirname "$0")" && pwd)
shots() { cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; mkdir -p e2e/zz /tmp/pictures/$1; cp $H/this.spec.ts e2e/zz/; sed "s/testMatch: \[[^]]*\]/testMatch: ['this.spec.ts']/" e2e/stress/playwright.config.ts > e2e/zz/config.ts; SHOTS=/tmp/pictures/$1 pnpm exec playwright test -c e2e/zz/config.ts --timeout 60000 --output /tmp/o || bad=1; }
bad=0; shots after; git stash -q; shots before; exit $bad
