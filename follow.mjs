// follow.mjs STATIC-FOLDER following|paused: opens and folds the last message at the end of the list, and says whether the list follows again.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, extname, normalize } from 'node:path'
const { chromium } = createRequire(process.cwd() + '/package.json')('@playwright/test')
const [folder, expected] = process.argv.slice(2)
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
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 390, height: 600 } })
page.on('console', (m) => { if (m.text().startsWith('SPY')) console.log(m.text().slice(0, 600)) })
await page.goto(`${at}/iframe.html?id=chat-messages-no-person-sent--each-kind&viewMode=story`, { waitUntil: 'load', timeout: 60000 })
const list = page.locator('[data-tail-scroll]')
await list.waitFor({ timeout: 30000 })
await page.addStyleTag({ content: '#storybook-root .h-110 { height: 260px !important }' })
await page.waitForTimeout(900)
const state = () => list.evaluate((el) => ({ state: el.dataset.tailScroll, below: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), room: getComputedStyle(el).paddingBottom }))
await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
await page.waitForTimeout(500)
const start = await state()
const toggle = page.locator('button[aria-expanded]').last()
await toggle.click(); await page.waitForTimeout(500)
const open = await state()
console.log('--- fold'); await toggle.click(); await page.waitForTimeout(700)
const folded = await state()
console.log(JSON.stringify({ start, open, folded, expected }))
await browser.close(); server.close()
if (start.state !== 'following' || open.state !== 'paused') { console.log('THE TRY ITSELF IS WRONG: it has to begin following and pause on opening'); process.exit(2) }
process.exit(folded.state === expected ? 0 : 1)
