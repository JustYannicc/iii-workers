# Pictures and clicks of one branch in real browsers. NAME.extra/name says which test, NAME.extra/browsers where.
# The page is built once and served: the dev server reloads it while Firefox and WebKit are still loading.
H=$(cd "$(dirname "$0")" && pwd); export LOOK=$(cat $H/name); export BROWSERS="$(cat $H/browsers 2>/dev/null || echo chromium)"
mkdir -p e2e/zz /tmp/pictures; cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; cp $H/look.spec.ts e2e/zz/look.spec.ts
cat > e2e/zz/vite.config.ts <<'X'
import { mergeConfig } from 'vite'
import base from '../../vite.config'
export default mergeConfig(base, {
  build: { outDir: '/tmp/zz-dist', emptyOutDir: true, reportCompressedSize: false, rollupOptions: { input: 'zz-look.html' } },
  preview: { proxy: {} },
})
X
cat > e2e/zz/config.ts <<'X'
import { defineConfig } from '@playwright/test'
const vite = 'pnpm exec vite'
const config = '--config e2e/zz/vite.config.ts'
export default defineConfig({
  testDir: '.', testMatch: 'look.spec.ts', workers: 1, retries: 0, timeout: 90_000, expect: { timeout: 30_000 }, reporter: [['list']], outputDir: '/tmp/o',
  use: { baseURL: 'http://127.0.0.1:4193', viewport: { width: 1440, height: 900 } },
  projects: (process.env.BROWSERS ?? 'chromium').trim().split(/\s+/).map((name) => ({ name, use: { browserName: name as 'chromium' } })),
  webServer: { command: `${vite} build ${config} && ${vite} preview ${config} --host 127.0.0.1 --port 4193 --strictPort`, cwd: process.cwd(), url: 'http://127.0.0.1:4193/zz-look.html', reuseExistingServer: false, timeout: 300_000 },
})
X
bad=0
pnpm exec playwright test -c e2e/zz/config.ts || bad=1
[ -f e2e/stress/marks.config.ts ] && { pnpm exec playwright test -c e2e/stress/marks.config.ts --output /tmp/pictures/marks || bad=1; }
exit $bad
