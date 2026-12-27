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
  resolve: { alias: [...(fixture.includes('folders') ? [{ find: '@/lib/iii-client', replacement: resolve('e2e/client.ts') }] : []), { find: '@', replacement: resolve('src') }], dedupe: ['react', 'react-dom'] }, build: { write: false, minify: false, rollupOptions: { input: resolve(fixture) } } })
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
  await page.goto('http://ade.test/'); await page.waitForSelector('[data-part]', { timeout: 20000 }); await page.waitForTimeout(600)
  for (const b of await page.locator('[data-part="web-answer"] button').all()) if (/header/i.test(await b.innerText())) { await b.click(); await page.waitForTimeout(300) }
  const chip = page.locator('[data-memory-chip]'); if (await chip.count()) { await chip.click(); await page.waitForTimeout(500); console.log(theme, name, 'memory open', await chip.getAttribute('aria-expanded'), 'focus back', await page.keyboard.press('Escape').then(() => page.waitForTimeout(300)).then(() => chip.evaluate((e) => e === document.activeElement))); await chip.click(); await page.waitForTimeout(500) }
  console.log(theme, name, 'header rows', await page.locator('[data-part="web-answer"] tbody tr').count())
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  const over = await page.evaluate(() => [...document.querySelectorAll('[data-part]')].filter((part) => { const right = (part.firstElementChild ?? part).getBoundingClientRect().right; return [...part.querySelectorAll('*')].some((e) => { const range = document.createRange(); range.selectNodeContents(e); return !e.closest('.sr-only') && range.getBoundingClientRect().right > Math.max(right, part.getBoundingClientRect().right) + 1 }) }).map((part) => part.dataset.part))
  console.log(theme, name, 'too wide:', over.join(' ') || 'none')
  console.log(theme, name, 'parts', await page.locator('[data-part]').count(), 'sideways', wide)
  await page.screenshot({ path: `${out}/${theme}-${name}.png`, fullPage: true })
})))
await browser.close(); process.exit(bad ? 1 : 0)
