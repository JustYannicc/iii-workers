// switch.mjs OUT before|after: real sizes of the switch and real taps beside it, under a mouse and under a finger
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
const [out, when] = process.argv.slice(2); mkdirSync(out, { recursive: true })
const result = await build({ configFile: false, root: '.', base: './', publicDir: false, logLevel: 'error', plugins: [react(), tailwindcss()], resolve: { alias: { '@': resolve('src') }, dedupe: ['react', 'react-dom'] }, build: { write: false, minify: false, rollupOptions: { input: resolve('e2e/switch.fixture.tsx') } } })
const files = new Map(); let head = ''
for (const f of result.output) { files.set(`/${f.fileName}`, f.type === 'chunk' ? f.code : f.source); if (f.type === 'chunk' && f.isEntry) head += `<script type="module" src="./${f.fileName}"></script>`; else if (f.fileName.endsWith('.css')) head += `<link rel="stylesheet" href="./${f.fileName}">` }
const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' }, browser = await chromium.launch(); let bad = 0
const is = (what, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok && when === 'after') bad++; console.log(ok ? 'ok  ' : 'NOT ', what, '->', JSON.stringify(got), ok ? '' : `wanted ${JSON.stringify(want)}`) }
for (const phone of [false, true]) for (const theme of ['light', 'dark']) {
  const context = await browser.newContext({ colorScheme: theme, deviceScaleFactor: 2, ...(phone ? { viewport: { width: 390, height: 420 }, hasTouch: true, isMobile: true } : { viewport: { width: 390, height: 420 } }) }), page = await context.newPage()
  page.on('pageerror', (e) => { bad++; console.log('PAGE ERROR', e.message) })
  await page.route('**/*', (route) => { const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="${theme}" class="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>` })
    const b = files.get(path); return b === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: types[path.split('.').pop()] ?? 'application/octet-stream', body: typeof b === 'string' ? b : Buffer.from(b) }) })
  await page.goto('http://ade.test/'); await page.waitForSelector('[data-part]'); await page.waitForTimeout(500); await page.screenshot({ path: `${out}/${theme}-${phone ? 'phone' : 'desktop'}.png` })
  if (theme === 'dark') { await context.close(); continue }
  const n = phone ? 'finger' : 'mouse'
  const box = (name) => page.getByRole('switch', { name }).evaluate((e) => { const t = e.querySelector('[data-slot="switch-thumb"]'), a = e.getBoundingClientRect(), b = t.getBoundingClientRect(); return { track: [a.width, a.height], thumb: [b.width, b.height], left: b.left - a.left, right: a.right - b.right, top: b.top - a.top } })
  is(`${n}: default`, (await box('default off')).track, [40, 24])
  const [w, h, t] = phone ? [38, 22, 18] : [30, 18, 14]
  is(`${n}: small, off`, await box('small off'), { track: [w, h], thumb: [t, t], left: 2, right: w - t - 2, top: 2 })
  is(`${n}: small, on`, await box('small on'), { track: [w, h], thumb: [t, t], left: w - t - 2, right: 2, top: 2 })
  for (const name of ['default off', 'small off']) for (const [away, counts] of [[0, true], [20, phone], [26, false]]) {
    const s = page.getByRole('switch', { name }), before = await s.getAttribute('aria-checked'), r = await s.boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2 - away
    await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)); await page.waitForTimeout(250); is(`${n}: ${name}, ${away}px above its middle: turns`, (await s.getAttribute('aria-checked')) !== before, counts)
  }
  await context.close()
}
await browser.close(); process.exit(bad ? 1 : 0)
