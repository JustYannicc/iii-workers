/// <reference lib="dom" />

import { fileURLToPath, URL } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build, type Rollup } from 'vite'

// The real Markdown component in a real browser, no engine: only a browser
// says what a reply makes it fetch. Every request to another origin is
// counted here and answered by this file, so nothing leaves the machine.
const ADE = 'http://ade.test'
const STRANGER = 'https://stranger.example'
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const web = (path: string) =>
  fileURLToPath(new URL(`../${path}`, import.meta.url))

// One build for the file: the tests share a worker.
test.describe.configure({ mode: 'default' })
test.use({ channel: process.env.CONSOLE_E2E_BROWSER_CHANNEL, video: 'off' })

const files = new Map<string, string | Uint8Array>()

test.beforeAll(async () => {
  test.setTimeout(240_000)
  const result = (await build({
    configFile: false,
    root: web('.'),
    base: './',
    publicDir: false,
    logLevel: 'error',
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': web('src') }, dedupe: ['react', 'react-dom'] },
    build: {
      write: false,
      minify: false,
      rollupOptions: { input: web('e2e/paste.fixture.tsx') },
    },
  })) as Rollup.RollupOutput
  let head = ''
  for (const file of result.output) {
    files.set(
      `/${file.fileName}`,
      file.type === 'chunk' ? file.code : file.source,
    )
    if (file.type === 'chunk' && file.isEntry) {
      head += `<script type="module" src="./${file.fileName}"></script>`
    } else if (file.fileName.endsWith('.css')) {
      head += `<link rel="stylesheet" href="./${file.fileName}">`
    }
  }
  files.set(
    '/',
    `<!doctype html><html data-theme="dark"><head>${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>`,
  )
})

const TYPES: Record<string, string> = {
  js: 'text/javascript',
  css: 'text/css',
  svg: 'image/svg+xml',
}

test('a paste behind typed words that ends in /co is sent', async ({ page }) => {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    const file = url.origin === ADE ? files.get(url.pathname) : undefined
    if (file === undefined) return route.fulfill({ status: 404, body: '' })
    const type = url.pathname === '/' ? 'text/html' : (TYPES[url.pathname.split('.').pop() ?? ''] ?? 'application/octet-stream')
    return route.fulfill({ contentType: type, body: typeof file === 'string' ? file : Buffer.from(file) })
  })
  await page.goto(ADE)
  const sent = () => page.evaluate(() => (window as unknown as { sent: string[] }).sent)
  const box = page.locator('[contenteditable="true"]')
  await page.evaluate(() => {
    const from = document.body.appendChild(document.createElement('textarea'))
    from.id = 'from'
    from.value = 'see src/x.ts and /co'
  })
  await page.locator('#from').focus()
  await page.keyboard.press('Control+A')
  await page.keyboard.press('Control+C')
  await box.click()
  await page.keyboard.type('hello ')
  await page.keyboard.press('Control+V')
  await page.waitForTimeout(500)
  await page.screenshot({ path: 'menu.png' })
  await expect(page.getByRole('option')).toHaveCount(0)
  await page.keyboard.type('m')
  await expect(page.getByRole('option').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+A')
  await page.keyboard.type('hello ')
  await page.keyboard.press('Control+V')
  await page.waitForTimeout(500)
  await page.keyboard.press('Enter')
  await expect.poll(sent).toEqual(['hello see src/x.ts and /co'])
})
