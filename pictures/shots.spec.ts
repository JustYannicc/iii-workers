import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { type Page, test } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build, type Rollup } from 'vite'

const PART = process.env.PART as string
const OUT = process.env.OUT as string
const ADE = 'http://ade.test'
const web = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))
const files = new Map<string, string | Uint8Array>()
const TYPES: Record<string, string> = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2' }
test.use({ contextOptions: { reducedMotion: 'reduce' }, video: 'off' })

test.beforeAll(async () => {
  test.setTimeout(240_000)
  const result = (await build({
    configFile: false, root: web('.'), base: './', publicDir: false, logLevel: 'error',
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': web('src') }, dedupe: ['react', 'react-dom'] },
    build: { write: false, minify: false, rollupOptions: { input: web(`e2e/${PART}.tsx`) } },
  })) as Rollup.RollupOutput
  let head = ''
  for (const file of result.output) {
    files.set(`/${file.fileName}`, file.type === 'chunk' ? file.code : file.source)
    if (file.type === 'chunk' && file.isEntry) head += `<script type="module" src="./${file.fileName}"></script>`
    else if (file.fileName.endsWith('.css') && !/katex|chunk/i.test(file.fileName)) head += `<link rel="stylesheet" href="./${file.fileName}">`
  }
  files.set('/', `<!doctype html><html data-theme="light" class="antialiased"><head>${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>`)
})

const asked: string[] = []
async function open(page: Page) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    asked.push(url.pathname)
    const body = url.origin === ADE ? files.get(url.pathname) : undefined
    if (body === undefined) return route.abort()
    return route.fulfill({ contentType: TYPES[url.pathname.split('.').pop() ?? ''] ?? 'text/html', body: typeof body === 'string' ? body : Buffer.from(body) })
  })
  await page.goto(`${ADE}/`)
  await page.waitForFunction(() => 'show' in window)
}
type W = { scenes: string[]; show(name: string): Promise<void>; mode(theme: string): void }

test('pictures', async ({ page }) => {
  test.setTimeout(240_000)
  mkdirSync(OUT, { recursive: true })
  await open(page)
  const scenes = await page.evaluate(() => (window as unknown as W).scenes)
  const said: Record<string, unknown> = {}
  for (const scene of scenes) {
    for (const theme of ['light', 'dark']) {
      for (const width of [860, 360]) {
        await page.setViewportSize({ width, height: /outside|tall/.test(scene) ? 1700 : 700 })
        await page.evaluate((one) => (window as unknown as W).mode(one), theme)
        asked.length = 0
        await page.evaluate((one) => (window as unknown as W).show(one), scene)
        await page.waitForTimeout(1200)
        // The page draws no further than the window: make it as tall as what is in it.
        const tall = await page.evaluate(() => Math.max(700, document.documentElement.scrollHeight))
        if (tall > 700) await page.setViewportSize({ width, height: tall }).then(() => page.waitForTimeout(400))
        const name = `${PART}-${scene}-${theme}-${width}`
        const shot = await page.screenshot({ fullPage: true, path: `${OUT}/${name}.png` })
        said[name] = {
          picture: createHash('sha256').update(shot).digest('hex').slice(0, 16),
          sideways: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          loaded: asked.filter((one) => /katex|chunk|woff/i.test(one)).length,
        }
      }
    }
  }
  writeFileSync(`${OUT}/${PART}.json`, JSON.stringify(said, null, 1))
  console.log(JSON.stringify(said, null, 1))
})
