import { chromium } from '@playwright/test'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
const web = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url))
const OUT = process.argv[2]
const out = await build({ configFile: false, root: web('.'), base: './', publicDir: false, logLevel: 'error', plugins: [react(), tailwindcss()],
  resolve: { alias: [{ find: /^@iii-dev\/console-ui$/, replacement: web('e2e/tmp-judge-console-ui.ts') }, { find: '@', replacement: web('src') }], dedupe: ['react', 'react-dom', '@iii-workers/icons'] },
  build: { write: false, minify: false, rollupOptions: { input: web('e2e/tmp-judge.fixture.tsx') } } })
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
let bad = 0; const ok = (what, yes) => { console.log(yes ? 'ok  ' : 'FAIL', what); if (!yes) bad++ }
await page.goto('http://ade.test/'); await page.waitForFunction(() => 'show' in window)
const show = async (id, w = 760) => { await page.evaluate(([i, x]) => window.show(i, x), [id, w]); await page.waitForTimeout(500) }
const judge = page.locator('.composer-desktop-toolbar .judge-ui-session-trigger'); const options = page.getByRole('button', { name: 'Chat options' })
const row = page.locator('[role="dialog"][aria-label="Chat options"] button[data-sheet-choice]', { hasText: 'Decision model' })
const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png` })
try {
  await show('one'); ok('at its default: no button', !(await judge.isVisible()))
  const gap = await page.locator('[data-fold="controls"]').evaluate((n) => getComputedStyle(n).display); ok('and no gap', gap === 'none'); await shot('1-default')
  await options.click(); await page.waitForTimeout(300); ok('a row that says Default', /Default/.test(await row.textContent())); await shot('2-menu')
  await options.press('Escape').catch(() => {}); await page.keyboard.press('Escape'); await page.waitForTimeout(300)
  await options.focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(300); await row.focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(700)
  const menu = page.locator('[role="menu"], .judge-ui-session-menu').first()
  ok('by keyboard: its own menu is open', await menu.isVisible()); ok('its button is back', await judge.isVisible()); ok('the focus is in its menu', await page.evaluate(() => !!document.activeElement?.closest('[role="menu"], [data-iii-ui="judge"], [role="dialog"]') )); await shot('3-own-menu')
  // Opened by keyboard, its menu starts on the (i), whose explanation takes the first Escape: so it is on iii's main too.
  let presses = 0; for (; presses < 3 && await menu.isVisible(); presses++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300) }
  console.log('Escape pressed', presses, 'times; focus on', await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.className?.slice?.(0, 60)} ${document.activeElement?.getAttribute('aria-label')}`))
  ok('closed again, it stays and has the focus', (await judge.isVisible()) && (await judge.evaluate((n) => n === document.activeElement)))
  await show('two'); ok('another chat: in the menu again', !(await judge.isVisible()))
  await page.evaluate(() => { window.broken = true }); await show('three'); await page.waitForTimeout(500); ok('a default without its key: the button is there', await judge.isVisible()); await shot('4-broken')
  let seen = 0; for (const id of ['four', 'five']) { await page.evaluate((i) => window.show(i, 760), id); await page.waitForTimeout(16); if (await judge.isVisible()) seen++; await page.waitForTimeout(400) } ok('and at once in the next chats', seen === 2)
  await page.evaluate(() => { window.broken = false }); await show('six'); await page.waitForTimeout(400); ok('set up again: gone', !(await judge.isVisible()))
  await show('seven', 430); await shot('5-430px')
} catch (e) { ok(String(e.message).split('\n')[0], false); await shot('failed') }
await browser.close(); console.log(bad ? `${bad} failed` : 'all good'); process.exit(bad ? 1 : 0)
