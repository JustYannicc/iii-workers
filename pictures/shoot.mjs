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
  resolve: { alias: [{ find: '@/lib/iii-client', replacement: resolve('e2e/client.ts') }, { find: '@', replacement: resolve('src') }], dedupe: ['react', 'react-dom'] }, build: { write: false, minify: false, rollupOptions: { input: resolve(fixture) } } })
const files = new Map(); let head = ''
for (const f of result.output) {
  files.set(`/${f.fileName}`, f.type === 'chunk' ? f.code : f.source)
  if (f.type === 'chunk' && f.isEntry) head += `<script type="module" src="./${f.fileName}"></script>`
  else if (f.fileName.endsWith('.css')) head += `<link rel="stylesheet" href="./${f.fileName}">`
}
const types = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2' }
const browser = await chromium.launch(); let bad = 0
await Promise.all(['light', 'dark'].flatMap((theme) => [['desktop', 1280], ['phone', 390]].map(async ([name, width]) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce' })
  page.on('pageerror', (e) => { bad++; console.log('PAGE ERROR', theme, name, e.message) })
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="${theme}" class="${theme}"><head>${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>` })
    const body = files.get(path)
    return body === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: types[path.split('.').pop()] ?? 'application/octet-stream', body: typeof body === 'string' ? body : Buffer.from(body) })
  })
  for (const show of ['shortcuts', 'email']) {
    await page.goto(`http://ade.test/?show=${show}`); await page.waitForSelector('[data-slot="dialog-content"]', { timeout: 20000 }); await page.waitForTimeout(500)
    await page.screenshot({ path: `${out}/${show}-${theme}-${name}.png` })
    if (show === 'email') {
      await page.fill('input[type=email]', 'ada@example.com'); await page.keyboard.press('Enter')
      await page.getByText('Check your inbox').waitFor({ timeout: 10000 }); await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/sent-${theme}-${name}.png` })
    }
  }
  await page.goto('http://ade.test/?show=context'); await page.locator('button').first().click(); await page.locator('[data-slot="popover-content"]').waitFor({ timeout: 10000 }); await page.waitForTimeout(400)
  await page.screenshot({ path: `${out}/context-${theme}-${name}.png` })
  console.log(theme, name, 'done')
})))
await browser.close(); process.exit(bad ? 1 : 0)
