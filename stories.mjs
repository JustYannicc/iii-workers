// stories.mjs STATIC-FOLDER OUT NAME=STORY-ID ...: each story dark and light, 1280 and 390 px wide, from a built Storybook. Says what is wider than the page.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { join, extname, normalize } from 'node:path'
const { chromium } = createRequire(process.cwd() + '/package.json')('@playwright/test')
const [folder, out, ...stories] = process.argv.slice(2)
const kinds = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
const server = createServer(async (q, r) => {
  try {
    const path = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname))
    const body = await readFile(join(folder, path))
    r.writeHead(200, { 'content-type': kinds[extname(path)] ?? 'application/octet-stream' }).end(body)
  } catch { r.writeHead(404).end() }
})
await new Promise((done, reject) => {
  server.once('error', reject)
  server.listen(18282, '127.0.0.1', done)
})
const at = `http://127.0.0.1:${server.address().port}`
await mkdir(out, { recursive: true })
const browser = await chromium.launch()
let red = 0
for (const one of stories) {
  const [name, id] = one.split('=')
  for (const theme of ['dark', 'light']) for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 600 }, deviceScaleFactor: 2, colorScheme: theme })
    try {
      await page.goto(`${at}/iframe.html?id=${id}&viewMode=story&globals=theme:${theme}`, { waitUntil: 'load', timeout: 60000 })
      await page.waitForFunction(() => document.querySelector('#storybook-root')?.childElementCount > 0, null, { timeout: 30000 })
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(900)
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      const smallTargets = await page.evaluate(() => [...document.querySelectorAll('button, a[href]')]
        .filter(el => !el.disabled && el.getClientRects().length)
        .map(el => ({ text: el.getAttribute('aria-label') || el.textContent?.trim(), width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
        .filter(el => el.width < 24 || el.height < 24))
      if (smallTargets.length) console.log(`${name} ${theme} ${width}: SMALL TARGETS ${JSON.stringify(smallTargets)}`)
      await page.screenshot({ path: `${out}/${name}-${theme}-${width}.png`, fullPage: true })
      console.log(`${name} ${theme} ${width}: ok${wide > 0 ? `, ${wide} px WIDER than the page` : ''}`)
    } catch (e) { red++; console.log(`${name} ${theme} ${width}: FAIL ${String(e).slice(0, 200)}`) }
    await page.close()
  }
}
await browser.close(); server.close(); process.exit(red ? 1 : 0)
