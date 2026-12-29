// Pictures of the top left for each build: the real built page on a plain
// server of its own. The ADE's version in `/runtime` is made up.
// NODE_WEB=…/ade/web node shots.mjs OUT
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'

import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'

// The built page and nothing behind it: the corner needs no engine.
const [out] = process.argv.slice(2)
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const server = createServer(async (request, response) => {
  const path = normalize(new URL(request.url, 'http://x').pathname)
  try {
    const file = join(process.env.NODE_WEB, 'dist', path === '/' ? 'index.html' : path)
    response.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream').end(await readFile(file))
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const page = `http://127.0.0.1:${server.address().port}/`
const require = createRequire(`${process.env.NODE_WEB}/package.json`)
const { chromium } = require('@playwright/test')
mkdirSync(out, { recursive: true })

const BUILDS = {
  stable: '1.18.4',
  dev: '1.18.4+dev',
  alpha: '1.19.0-alpha.2',
  rc: '1.19.0-rc.1',
}
const browser = await chromium.launch()
const failures = []

async function shoot(theme, build, size) {
  const phone = size === true
  const narrow = size === 'narrow'
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 700 } : { width: narrow ? 814 : 1280, height: 720 },
    deviceScaleFactor: 2,
    colorScheme: theme,
  })
  await context.addInitScript((t) => localStorage.setItem('iii-theme', t), theme)
  // The phone's header shows the mark only with one panel open.
  if (phone)
    await context.addInitScript(() =>
      localStorage.setItem('iii-workspace-tabs', JSON.stringify({ tabs: [{ id: 'tab-home', columns: 1, screens: ['chat'] }], activeTabId: 'tab-home' })),
    )
  const tab = await context.newPage()
  await tab.route('**/runtime', (route) =>
    route.fulfill({
      json: { namespace: 'default', engine_url: 'ws://127.0.0.1:9', version: BUILDS[build], telemetry: { enabled: false } },
    }),
  )
  const name = `${phone ? 'phone' : narrow ? 'narrow' : 'wide'}-${theme}-${build}`
  try {
    await tab.goto(page, { waitUntil: 'domcontentloaded' })
    const marks = tab.locator('header:visible [role="img"][aria-label="iii"]')
    await marks.first().waitFor({ timeout: 20_000 })
    if (build !== 'stable')
      await tab.locator('header:visible [data-stage]').first().waitFor({ timeout: 10_000 })
    await tab.waitForTimeout(1500)
    const icon = await tab.evaluate(
      () => document.querySelector('link[rel="icon"]').href,
    )
    const title = await tab
      .locator('header:visible [data-stage]')
      .first()
      .getAttribute('title', { timeout: 500 })
      .catch(() => null)
    await tab.screenshot({
      path: `${out}/${name}.png`,
      clip: { x: 0, y: 0, width: phone ? 390 : narrow ? 814 : 640, height: phone ? 220 : 48 },
    })
    if (build === 'rc' && !size)
      await tab.screenshot({ path: `${out}/full-${theme}.png` })
    console.log(name, icon.split('/').pop(), title)
    if (build !== 'stable' && !narrow) {
      const word = tab.locator('header:visible [data-stage] > span').last()
      const clip = await word.boundingBox()
      await word.evaluate((node) => (node.style.visibility = 'hidden'))
      const behind = (await tab.screenshot({ clip })).toString('base64')
      const lowest = await tab.evaluate(async (png) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]))
        const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')
        canvas.drawImage(image, 0, 0)
        const { data } = canvas.getImageData(0, 0, image.width, image.height)
        const line = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
        let low = 21
        for (let i = 0; i < data.length; i += 4)
          low = Math.min(low, 1.05 / (0.2126 * line(data[i]) + 0.7152 * line(data[i + 1]) + 0.0722 * line(data[i + 2]) + 0.05))
        return low
      }, behind)
      console.log(name, `white on this, at its lightest point: ${lowest.toFixed(1)} to 1`)
      if (lowest < 4.5) failures.push(`${name}: contrast ${lowest.toFixed(1)}, 4.5 is needed`)
    }
  } catch (error) {
    failures.push(`${name}: ${error.message.split('\n')[0]}`)
  }
  await context.close()
}

const jobs = []
for (const theme of ['light', 'dark'])
  for (const build of Object.keys(BUILDS)) jobs.push([theme, build, false])
jobs.push(['light', 'stable', 'narrow'], ['light', 'rc', 'narrow'], ['dark', 'dev', 'narrow'])
jobs.push(['light', 'stable', true], ['light', 'dev', true], ['dark', 'alpha', true], ['light', 'rc', true])
// Two at a time: quick, and light on the shared machine.
await Promise.all(
  [0, 1].map(async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(...job)
  }),
)

// One sheet with everything, icons included.
const icons = ['icon', 'icon-blueprint', 'icon-night', 'icon-sunrise']
const sheet = await browser.newPage({
  viewport: { width: 1340, height: 600 },
  deviceScaleFactor: 2,
})
const { readFileSync, existsSync } = await import('node:fs')
const data = (file, type) =>
  existsSync(file) ? `data:${type};base64,${readFileSync(file).toString('base64')}` : ''
const rows = Object.keys(BUILDS)
  .map((build, i) => {
    const icon = data(`${process.env.NODE_WEB}/public/icons/${icons[i]}.svg`, 'image/svg+xml')
    const shot = (theme) => `<img width=520 src="${data(`${out}/wide-${theme}-${build}.png`, 'image/png')}">`
    return `<tr><td>${build}<td><img width=72 src="${icon}"><img width=32 src="${icon}"><img width=16 src="${icon}"><td>${shot('light')}<td>${shot('dark')}`
  })
  .join('')
const phones = [['light', 'stable'], ['light', 'dev'], ['dark', 'alpha'], ['light', 'rc']]
  .map(([theme, build]) => `<img width=300 src="${data(`${out}/phone-${theme}-${build}.png`, 'image/png')}">`)
  .join('')
const narrows = ['light-stable', 'light-rc', 'dark-dev']
  .map((name) => `<img width=620 src="${data(`${out}/narrow-${name}.png`, 'image/png')}">`)
  .join('')
await sheet.setContent(
  `<style>body{font:15px sans-serif;margin:20px;background:#888}td{padding:10px;color:#fff}img{margin-right:8px;vertical-align:middle}</style><table>${rows}</table><p>${phones}</p><p>${narrows}</p>`,
)
await sheet.screenshot({ path: `${out}/sheet.png`, fullPage: true })
await browser.close()
server.close()
server.closeAllConnections()
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
