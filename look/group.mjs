const PAGE = 'group'
import { chromium } from '@playwright/test'
const shots = process.env.SHOTS, at = 'http://127.0.0.1:4199/look/'
const b = await chromium.launch(); let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(60), JSON.stringify(v)) }
const open = async (name, q, w, h, phone) => {
  const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: name.startsWith('light') ? 'light' : 'dark', ...(phone ? { hasTouch: true, isMobile: true } : {}) })
  const p = await c.newPage(), errors = []; p.on('pageerror', (e) => { errors.push(e.message.slice(0, 300)); console.log(`${name} ERROR`, (e.stack ?? '').slice(0, 900)) })
  await p.goto(`${at}${PAGE}.html?${q}`); return { p, errors, shot: (n) => p.screenshot({ path: `${shots}/${PAGE}-${name}-${n}.png` }) }
}
const each = async (list, f) => { await Promise.all(list.map(async (x) => { try { await f(...x) } catch (e) { check(`${x[0]}: runs to the end`, false, e.message.slice(0, 500)) } })); await b.close(); process.exit(bad ? 1 : 0) }
const items = (p) => p.locator('[role="menuitem"]:visible').allInnerTexts()
await each([['dark', '', 560, 720], ['light', 'theme=light', 560, 720], ['compact', 'compact', 560, 560], ['light-more', 'theme=light&colors=red,green', 560, 720], ['more', 'colors=purple,yellow', 560, 720], ['phone', 'width=390', 390, 780, true]], async (name, q, w, h, phone) => {
  const { p, errors, shot } = await open(name, q, w, h, phone)
  const heading = (n) => p.locator('[data-chat-group-header]', { hasText: n }).first(); await heading('Offline mode').waitFor({ timeout: 60_000 }); await p.waitForTimeout(600); await shot('rest')
  if (!phone) { await p.locator('[data-conversation-id="quick"]').hover(); await p.waitForTimeout(250); await shot('hover') }
  await heading('Offline mode').click({ button: 'right' }); await p.waitForTimeout(400); await shot('menu'); const all = await items(p); check(`${name}: Settle group is there`, all.includes('Settle group'), all)
  await p.getByRole('menuitem', { name: 'Settle group' }).click(); await p.waitForTimeout(500); await shot('settled'); const said = await p.locator('body').innerText(); check(`${name}: it says what stayed`, /settled/i.test(said) && /when done/.test(said), said.slice(-260))
  const shelf = p.locator('.conversation-group-header[data-shelf="settled"]'); await (phone ? shelf.tap() : shelf.click()); await p.waitForTimeout(400); await shot('shelf')
  await p.getByRole('button', { name: /undo/i }).first().click(); await p.waitForTimeout(400); check(`${name}: undone`, (await shelf.count()) === 0, await shelf.count())
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); check(`${name}: nothing sticks out`, wide <= 0, wide); check(`${name}: no errors`, errors.length === 0, errors)
})
