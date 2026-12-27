import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { chromium } from '@playwright/test'
const dist = new URL('./dist', import.meta.url).pathname
const out = process.env.PICS
mkdirSync(out, { recursive: true })
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const server = createServer((req, res) => {
  const f = join(dist, new URL(req.url, 'http://x').pathname)
  if (!f.startsWith(dist) || !existsSync(f)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f))
}).listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
const url = `http://127.0.0.1:${server.address().port}/.pics/index.html`
const browser = await chromium.launch()
const bad = []
const check = (ok, what) => { console.log(ok ? 'ok  ' : 'BAD ', what); if (!ok) bad.push(what) }
const sizes = { wide: { viewport: { width: 1440, height: 900 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } }
const chats = ['subagent', 'fork', 'plain', 'longfold', 'noproject', 'forknoproject', 'everything', 'schedule', 'longschedule', 'readonly', 'claude', 'draft']
async function page(size, theme, chat) {
  const c = await browser.newContext({ ...sizes[size], colorScheme: theme })
  const p = await c.newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', (e) => check(false, `${size} ${chat} page error: ${(e.stack ?? e.message).slice(0, 700)}`))
  await p.goto(`${url}?theme=${theme}&chat=${chat}`)
  await p.waitForSelector('[data-chat-breadcrumb]', { timeout: 15000 })
  await p.waitForTimeout(400)
  return p
}
const clip = (size) => ({ x: 0, y: 0, width: sizes[size].viewport.width, height: 110 })
const jobs = []
for (const size of ['phone', 'wide']) for (const theme of ['dark', 'light']) for (const chat of chats) jobs.push([size, theme, chat])
async function still([size, theme, chat]) {
  const p = await page(size, theme, chat)
  await p.screenshot({ path: `${out}/${chat}-${size}-${theme}.png`, clip: clip(size) })
  if (theme === 'dark') {
    const m = await p.evaluate(() => {
      const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && [Math.round(r.left), Math.round(r.right), Math.round(r.width)] }
      return { project: box('[data-project-crumb]'), parent: box('[data-origin-crumb]'), folded: !!document.querySelector('[data-parent-breadcrumb-ellipsis]'), title: box('[data-chat-breadcrumb] h2'), badge: box('[data-header-badge]'), close: box('[aria-label="close panel"]'), overflow: document.documentElement.scrollWidth > innerWidth }
    })
    console.log(size, chat, JSON.stringify(m))
    check(m.close && m.close[1] <= sizes[size].viewport.width && !m.overflow, `${size} ${chat}: header stays inside`)
    check(m.title && m.title[2] >= 40, `${size} ${chat}: title is readable (${m.title?.[2]}px)`)
  }
  await p.context().close()
}
await Promise.all([0, 1, 2].map(async () => { while (jobs.length) { const j = jobs.shift(); await still(j).catch((e) => check(false, `${j}: ${e.message.slice(0, 160)}`)) } }))

const rows = (p) => p.locator('[role=menuitem]').allTextContents()
for (const theme of ['dark', 'light']) await (async () => {
  let p = await page('wide', theme, 'subagent')
  await p.locator('[data-chat-title]').click()
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${out}/menu-wide-${theme}.png`, clip: { x: 0, y: 0, width: 1440, height: 320 } })
  check((await rows(p)).includes('Conversation details'), 'click opens the menu')
  await p.locator('[data-chat-title]').click(); await p.waitForTimeout(300)
  check((await rows(p)).length === 0, 'a second click closes it')
  await p.locator('[data-chat-title]').click(); await p.waitForTimeout(300)
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  check(await p.locator('[data-chat-title]').evaluate((e) => e === document.activeElement), 'Escape gives the focus back')
  await p.locator('[data-chat-title]').dblclick(); await p.waitForTimeout(400)
  const field = p.locator('input[aria-label="Chat title"]')
  check((await field.count()) === 1 && (await field.evaluate((e) => e === document.activeElement)), 'double click renames, field has the focus')
  check((await rows(p)).length === 0, 'no menu over the field')
  await p.screenshot({ path: `${out}/rename-wide-${theme}.png`, clip: clip('wide') })
  await p.keyboard.type('Read the red tests'); await p.keyboard.press('Enter'); await p.waitForTimeout(200)
  check((await p.locator('[data-chat-breadcrumb] h2').textContent()) === 'Read the red tests', 'Enter saves')
  check(await p.locator('[data-chat-title]').evaluate((e) => e === document.activeElement), 'focus is on the title after Enter')
  await p.keyboard.press('F2'); await p.waitForTimeout(100)
  check((await field.count()) === 1, 'F2 renames')
  await p.keyboard.press('Escape')
  await p.locator('[data-origin-crumb]').click({ button: 'right' }); await p.waitForTimeout(300)
  await p.screenshot({ path: `${out}/parent-menu-wide-${theme}.png`, clip: { x: 0, y: 0, width: 1440, height: 320 } })
  check((await rows(p)).includes('Delete'), 'right click on the parent opens its menu')
  await p.getByRole('menuitem', { name: 'Delete' }).click(); await p.waitForTimeout(200)
  check((await p.evaluate(() => window.__log)).includes('remove parent'), 'the parent’s menu is about the parent')
  await p.locator('[data-origin-crumb]').click({ button: 'right' }); await p.waitForTimeout(200)
  await p.getByRole('menuitem', { name: 'Conversation details' }).click(); await p.waitForTimeout(500)
  check((await p.getByRole('textbox', { name: 'Name', exact: true }).inputValue()) === 'Plan the release', 'details are the parent’s')
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  await p.locator('[data-origin-crumb]').click(); await p.waitForTimeout(100)
  check((await p.evaluate(() => window.__log)).includes('open parent'), 'a click opens the parent')
  await p.locator('[data-project-crumb]').click({ button: 'right' }); await p.waitForTimeout(300)
  check((await rows(p)).join() === 'New chat in iii-hq-workers,Edit project', 'the project’s menu')
  await p.keyboard.press('Escape'); await p.waitForTimeout(200)
  await p.locator('[data-project-crumb]').click()
  check((await p.evaluate(() => window.__log)).some((l) => l.startsWith('new in ')), 'the project starts a chat')
  await p.locator('[data-chat-breadcrumb]').click({ button: 'right', position: { x: 700, y: 8 } }); await p.waitForTimeout(300)
  check((await rows(p)).includes('Conversation details'), 'right click beside the title opens the chat’s menu')
  await p.keyboard.press('Escape'); await p.waitForTimeout(200)
  await p.locator('[data-origin-crumb]').hover(); await p.waitForTimeout(500)
  await p.screenshot({ path: `${out}/tooltip-wide-${theme}.png`, clip: clip('wide') })
  await p.context().close()

  p = await page('phone', theme, 'longfold')
  await p.locator('[data-chat-title]').tap(); await p.waitForTimeout(400)
  await p.screenshot({ path: `${out}/menu-phone-${theme}.png`, clip: { x: 0, y: 0, width: 390, height: 420 } })
  check((await rows(p)).includes('Conversation details'), 'a tap opens the menu')
  await p.context().close()
})().catch((e) => check(false, `flow ${theme}: ${e.message.slice(0, 500)}`))
await (async () => {
  let p = await page('phone', 'dark', 'longfold')
  const cdp = await p.context().newCDPSession(p)
  const hold = async (sel, dy = 0) => {
    const b = await p.locator(sel).boundingBox()
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 + dy }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.waitForTimeout(400)
  }
  await hold('[data-origin-crumb]')
  check((await rows(p)).includes('Delete'), 'long press on the folded parent opens its menu')
  check((await p.evaluate(() => window.__log)).length === 0, 'and does not open the chat')
  await p.screenshot({ path: `${out}/parent-menu-phone-dark.png`, clip: { x: 0, y: 0, width: 390, height: 420 } })
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  await hold('[data-project-crumb]')
  check((await rows(p)).includes('Edit project'), 'long press on the project opens its menu')
  check((await p.evaluate(() => window.__log)).length === 0, 'and starts no chat')
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  await hold('[data-chat-title]')
  check((await p.locator('[role=menu]').count()) === 1, 'long press on the title opens one menu')
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  await p.context().close()
  p = await page('phone', 'dark', 'longfold')
  // 44 px under a finger: 21 px off the middle still hits.
  const hit = (sel) => p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2
    return [[0, -21], [0, 21], [-21, 0], [21, 0]].map(([dx, dy]) => document.elementFromPoint(x + dx, y + dy)?.closest(s) ? true : (document.elementFromPoint(x + dx, y + dy)?.outerHTML ?? '').slice(0, 120)) }, sel)
  for (const s of ['[data-origin-crumb]', '[data-project-crumb]', '[data-chat-title]']) { const h = await hit(s); check(h.every((v) => v === true) || (s.includes('project') && h[0] === true && h[1] === true), `44px target ${s} ${JSON.stringify(h)}`) }
  await p.context().close()
})().catch((e) => check(false, `touch: ${e.message.slice(0, 500)}`))
{
  const p = await (await browser.newContext({ viewport: { width: 1000, height: 1600 } })).newPage()
  for (const size of ['phone', 'wide']) for (const theme of ['dark', 'light']) {
    await p.setContent('<body style="margin:0;background:#888;font:12px sans-serif">' + chats.map((c) => { const f = `${out}/${c}-${size}-${theme}.png`; return existsSync(f) ? `<div>${c}</div><img style="width:${size === 'phone' ? 390 : 1000}px;display:block" src="data:image/png;base64,${readFileSync(f).toString('base64')}">` : '' }).join('') + '</body>')
    await p.waitForTimeout(200)
    await p.screenshot({ path: `${out}/sheet-${size}-${theme}.png`, fullPage: true })
  }
}
await browser.close(); server.close()
console.log(bad.length ? `\n${bad.length} BAD` : '\nall ok')
process.exit(bad.length ? 1 : 0)
