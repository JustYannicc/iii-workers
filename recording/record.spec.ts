/// <reference lib="dom" />

import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build, type Rollup } from 'vite'

// The real controls in a real browser, no engine: only a browser says what
// fades while the page changes its colors.
const ADE = 'http://ade.test'
const web = (path: string) =>
  fileURLToPath(new URL(`../${path}`, import.meta.url))

// One build for the file: the tests share a worker.
test.describe.configure({ mode: 'default' })
test.use({
  channel: process.env.CONSOLE_E2E_BROWSER_CHANNEL,
  video: { mode: 'on', size: { width: 1000, height: 640 } },
  viewport: { width: 1000, height: 640 },
  colorScheme: 'light',
  contextOptions: { reducedMotion: 'no-preference' },
})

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
      rollupOptions: { input: web('e2e/theme-switch.fixture.tsx') },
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
    `<!doctype html><html><head>${head}</head><body class="font-sans"><div id="root"></div></body></html>`,
  )
})

const TYPES: Record<string, string> = {
  js: 'text/javascript',
  css: 'text/css',
  svg: 'image/svg+xml',
}

async function open(page: Page): Promise<void> {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    const body = url.origin === ADE ? files.get(url.pathname) : undefined
    if (body === undefined) return route.abort()
    const type = TYPES[url.pathname.split('.').pop() ?? ''] ?? 'text/html'
    return route.fulfill({
      contentType: type,
      body: typeof body === 'string' ? body : Buffer.from(body),
    })
  })
  await page.goto(`${ADE}/`)
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  // The menu that stood out most: it lies open while the page changes.
  await page.getByRole('combobox', { name: 'Contrast' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await page.waitForTimeout(400)
}


test('record', async ({ page }) => {
  const out = process.env.OUT as string
  mkdirSync(out, { recursive: true })
  await open(page)
  const cdp = await page.context().newCDPSession(page)
  const frames: { at: number; data: string }[] = []
  cdp.on('Page.screencastFrame', (frame) => {
    frames.push({ at: frame.metadata.timestamp ?? 0, data: frame.data })
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId })
  })
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  await page.waitForTimeout(500)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(900)
  await cdp.send('Page.stopScreencast')
  for (const [i, { at, data }] of frames.entries()) {
    writeFileSync(`${out}/${String(i).padStart(3, '0')}-${Math.round((at - frames[0].at) * 1000)}.png`, Buffer.from(data, 'base64'))
  }
  console.log(frames.length, 'frames')
  await page.close()
  await page.video()?.saveAs(`${out}/switch.webm`)
})
