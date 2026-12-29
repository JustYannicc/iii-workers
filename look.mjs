import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { build } from 'vite'
const web = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url))
const result = await build({ configFile: false, root: web('.'), publicDir: false, logLevel: 'error', resolve: { alias: { '@': web('src') } }, build: { write: false, minify: false, rollupOptions: { input: web('e2e/look.tsx'), output: { inlineDynamicImports: true } } } })
const code = result.output.find((f) => f.type === 'chunk' && f.isEntry).code
const page = await (await chromium.launch()).newPage()
await page.route('**/*', (route) => { const { pathname } = new URL(route.request().url()); return route.fulfill(pathname === '/' ? { contentType: 'text/html', body: '<!doctype html><script type="module" src="/look.js"></script>' } : { contentType: 'text/javascript', body: code }) })
await page.goto('http://ade.test/'); await page.waitForFunction(() => 'send' in window)
let bad = 0
for (const [what, size, shrinks, noise, want] of [
  ['shrunk, as before', [4000, 2250], true, false, (r) => r.width === 2576 && /resized/.test(r.label)],
  ['its own size', [4000, 2250], false, false, (r) => r.width === 4000 && r.mime === 'image/png' && !/resized/.test(r.label)],
  ['its own size, too many bytes for a PNG', [3000, 2000], false, true, (r) => r.mime === 'image/jpeg' && r.mb <= 3.7 && r.width >= 2576],
  ['over 8,000 px', [9000, 1000], false, false, (r) => r.width === 8000],
]) { const r = await page.evaluate((args) => window.send(...args), [...size, shrinks, noise]); const ok = want(r) && r.failures.length === 0; if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', what, JSON.stringify(r)) }
await page.context().browser().close(); process.exit(bad ? 1 : 0)
