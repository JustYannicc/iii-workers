// typed.mjs OUT before|after: types into real forms in Chromium, clicks beside them, presses Escape, and says what is left
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
const [out, when] = process.argv.slice(2); mkdirSync(out, { recursive: true })
const result = await build({ configFile: false, root: '.', base: './', publicDir: false, logLevel: 'error', plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve('src') }, dedupe: ['react', 'react-dom'] }, worker: { format: 'es' }, build: { write: false, minify: false, rollupOptions: { input: resolve('e2e/typed.fixture.tsx') } } })
const files = new Map(); let head = ''
for (const f of result.output) { files.set(`/${f.fileName}`, f.type === 'chunk' ? f.code : f.source); if (f.type === 'chunk' && f.isEntry) head += `<script type="module" src="./${f.fileName}"></script>`; else if (f.fileName.endsWith('.css')) head += `<link rel="stylesheet" href="./${f.fileName}">` }
const types = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2', ttf: 'font/ttf' }
const browser = await chromium.launch(); let bad = 0
const expect = (what, got, want) => { const ok = got === want; if (!ok && when === 'after') bad++; console.log(ok ? 'ok  ' : 'NOT ', what, '->', got) }
for (const phone of [false, true]) for (const kind of ['engine', 'code', 'view']) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 900 } })
  const page = await context.newPage(); page.on('pageerror', (e) => { bad++; console.log('PAGE ERROR', kind, e.message) })
  await page.route('**/*', (route) => { const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="light" class="light"><head><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>` })
    const body = files.get(path); return body === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: types[path.split('.').pop()] ?? 'application/octet-stream', body: typeof body === 'string' ? body : Buffer.from(body) }) })
  await page.goto(`http://ade.test/#${kind}`); await page.waitForSelector('[data-part]')
  const name = `${phone ? 'phone' : 'desktop'} ${kind}`, dialog = page.getByRole('dialog'), calm = () => page.waitForTimeout(500)
  const hit = (l) => (phone ? l.tap() : l.click())
  const open = async () => { if (kind === 'view') { await hit(page.getByRole('button', { name: 'switch traces view' })); await hit(page.getByRole('menuitem', { name: /save/i }).first()) } else await hit(page.locator('#open')); await dialog.waitFor(); if (kind === 'code') await page.locator('.monaco-editor').first().waitFor({ timeout: 15000 }); await calm() }
  const beside = async () => { await (phone ? page.touchscreen.tap(195, 12) : page.mouse.click(12, 450)); await calm() }
  const isOpen = async () => (await dialog.count()) > 0
  const text = () => (kind === 'code' ? page.locator('[data-text]').textContent() : dialog.locator('input').first().inputValue())
  const type = async () => { const at = kind === 'code' ? page.locator('.monaco-editor .view-lines').first() : dialog.locator('input').first(); await hit(at); await page.keyboard.type('shop'); await calm() }
  await open(); await beside(); expect(`${name}: empty, click beside: open`, await isOpen(), false)
  if (!(await isOpen())) await open(); await page.keyboard.press('Escape'); await calm(); expect(`${name}: empty, Escape: open`, await isOpen(), false)
  if (!(await isOpen())) await open(); await type(); const typed = await text(); expect(`${name}: typed text arrived`, typed.includes('shop'), true)
  await page.screenshot({ path: `${out}/${name.replace(' ', '-')}-typed.png` })
  await beside(); expect(`${name}: typed, click beside: open`, await isOpen(), true)
  if (await isOpen()) expect(`${name}: the text`, await text(), typed); else { await open(); await type() }
  await page.keyboard.press('Escape'); await calm(); expect(`${name}: typed, Escape: open`, await isOpen(), true)
  if (await isOpen()) { await hit(dialog.getByRole('button', { name: /^(close|cancel)$/i }).first()); await calm(); expect(`${name}: Close: open`, await isOpen(), false) }
  await context.close()
}
await browser.close(); process.exit(bad ? 1 : 0)
