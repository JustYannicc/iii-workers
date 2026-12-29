import { chromium } from '@playwright/test'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
const web = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url))
const OUT = process.argv[2]
const out = await build({ configFile: false, root: web('.'), base: './', publicDir: false, logLevel: 'error', plugins: [react(), tailwindcss()],
  resolve: { alias: [{ find: /^@iii-dev\/console-ui$/, replacement: web('e2e/tmp-saved-console-ui.ts') }, { find: '@', replacement: web('src') }], dedupe: ['react', 'react-dom', '@iii-workers/icons'] },
  build: { write: false, minify: false, rollupOptions: { input: web('e2e/tmp-saved.fixture.tsx') } } })
const files = new Map(); let head = ''
for (const f of out.output) { files.set(`/${f.fileName}`, f.type === 'chunk' ? f.code : f.source)
  if (f.type === 'chunk' && f.isEntry) head += `<script type="module" src="./${f.fileName}"></script>`
  else if (f.fileName.endsWith('.css')) head += `<link rel="stylesheet" href="./${f.fileName}">` }
files.set('/', `<!doctype html><html data-theme="dark"><head>${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>`)
const T = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 900, height: 560 }, deviceScaleFactor: 2 })
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message)); page.setDefaultTimeout(8000)
await page.route('**/*', (r) => { const u = new URL(r.request().url()); const b = files.get(u.pathname)
  return b === undefined ? r.fulfill({ status: 404 }) : r.fulfill({ contentType: T[u.pathname.split('.').pop()] ?? 'text/html', body: typeof b === 'string' ? b : Buffer.from(b) }) })
await page.goto('http://ade.test/'); await page.evaluate(() => document.fonts.ready)
const shot = page.locator('#shot'); const use = page.getByRole('button', { name: /Use the saved ORCHARD_TOKEN/ })
await use.waitFor(); await shot.screenshot({ path: `${OUT}/offer.png` })
await use.click(); await page.getByText('This hands your saved').waitFor(); await page.waitForTimeout(300); await shot.screenshot({ path: `${OUT}/card.png` })
console.log(await shot.innerText())
await browser.close()
