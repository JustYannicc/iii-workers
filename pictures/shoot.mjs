// shoot.mjs FIXTURE OUT: builds the fixture as remote-pictures.spec.ts does, takes it in both themes and widths
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
const [fixture, out] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const result = await build({ configFile: false, root: '.', base: './', publicDir: false, logLevel: 'error', plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve('src') }, dedupe: ['react', 'react-dom'] }, build: { write: false, minify: false, rollupOptions: { input: resolve(fixture) } } })
const files = new Map(); let head = ''
for (const f of result.output) {
  files.set(`/${f.fileName}`, f.type === 'chunk' ? f.code : f.source)
  if (f.type === 'chunk' && f.isEntry) head += `<script type="module" src="./${f.fileName}"></script>`
  else if (f.fileName.endsWith('.css')) head += `<link rel="stylesheet" href="./${f.fileName}">`
}
const types = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2' }
const browser = await chromium.launch(); let bad = 0
await Promise.all(['light', 'dark'].flatMap((theme) => [['desktop', 1280], ['phone', 390]].map(async ([name, width]) => {
  const page = await browser.newPage({ viewport: { width, height: 1500 }, colorScheme: theme, reducedMotion: 'reduce' })
  page.on('pageerror', (e) => { bad++; console.log('PAGE ERROR', theme, name, e.message) })
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="${theme}" class="${theme}"><head>${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>` })
    const body = files.get(path)
    return body === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: types[path.split('.').pop()] ?? 'application/octet-stream', body: typeof body === 'string' ? body : Buffer.from(body) })
  })
  await page.goto('http://ade.test/'); await page.waitForSelector('[data-part]', { state: 'attached', timeout: 20000 }); await page.waitForTimeout(600)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  const over = await page.evaluate(() => [...document.querySelectorAll('[data-part]')].filter((part) => { const right = (part.firstElementChild ?? part).getBoundingClientRect().right; return [...part.querySelectorAll('*')].some((e) => { const range = document.createRange(); range.selectNodeContents(e); return !e.closest('.sr-only') && range.getBoundingClientRect().right > Math.max(right, part.getBoundingClientRect().right) + 1 }) }).map((part) => part.dataset.part))
  console.log(theme, name, 'too wide:', over.join(' ') || 'none')
  console.log(theme, name, 'parts', await page.locator('[data-part]').count(), 'sideways', wide)
  await page.screenshot({ path: `${out}/${theme}-${name}.png`, fullPage: true })
  const box = page.locator('[data-part="side"] input')
  if (await box.count()) {
    const at = async (what) => console.log(theme, name, 'KEYS', what, JSON.stringify(await page.evaluate(() => { const i = document.querySelector('[data-part="side"] input'); return { value: i.value, focus: i === document.activeElement, active: !!i.getAttribute('aria-activedescendant'), picked: document.querySelector('[data-part="side"] [data-picked]').dataset.picked } })))
    for (const part of ['side', 'narrow']) console.log(theme, name, 'FIELD', part, JSON.stringify(await page.locator(`[data-part="${part}"] input`).evaluate((i) => { const c = getComputedStyle(i); return { height: c.height, font: c.fontSize, left: c.paddingLeft, right: c.paddingRight } })))
    await box.focus(); const calm = () => page.waitForTimeout(500); await page.keyboard.type('a'); await calm(); await at('typed'); await page.keyboard.press('Enter'); await calm(); await at('enter'); await page.keyboard.press('ArrowDown'); await calm(); await page.keyboard.press('Enter'); await calm(); await at('down, enter'); await page.keyboard.press('ArrowUp'); await calm(); await page.keyboard.press('Enter'); await calm(); await at('up, enter'); await page.keyboard.press('Escape'); await calm(); await at('escape'); await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('/'); await calm(); await at('slash')
    await box.focus(); await page.keyboard.type('cron'); await calm(); await page.locator('[data-part="side"] button[aria-label="Clear"]').click(); await at('clear button')
  }
})))
await browser.close(); process.exit(bad ? 1 : 0)
