const PAGE = 'title'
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
await each([['dark', '', 980, 620], ['light', 'theme=light', 980, 620], ['long', 'long', 760, 560], ['phone', '', 390, 780, true], ['light-phone', 'theme=light&long', 390, 780, true]], async (name, q, w, h, phone) => {
  const { p, errors, shot } = await open(name, q, w, h, phone)
  const title = p.locator('h2 button[aria-haspopup="menu"]'); await title.waitFor({ timeout: 60_000 }); await p.waitForTimeout(700); await shot('rest')
  const box = await title.boundingBox(); check(`${name}: the title is inside`, box.x >= 0 && box.x + box.width <= w, box); if (phone) check(`${name}: a finger finds it`, box.height >= 44, box.height)
  if (!phone) { await title.hover(); await p.waitForTimeout(250); await shot('hover') }
  const began = Date.now(); await (phone ? title.tap() : title.click()); await p.locator('[role="menuitem"]').first().waitFor(); check(`${name}: the menu comes at once`, Date.now() - began < 300, Date.now() - began)
  await p.waitForTimeout(350); await shot('menu'); const all = await items(p); check(`${name}: all entries`, ['Conversation details', 'Pin', 'Snooze', 'Settle', 'Archive'].every((x) => all.some((i) => i.startsWith(x))), all)
  await p.keyboard.press('Escape'); await p.waitForTimeout(300); check(`${name}: Escape closes it, back on the title`, (await items(p)).length === 0 && (await title.evaluate((e) => e === document.activeElement)), await items(p))
  if (!phone) {
    await p.keyboard.press('Enter'); await p.waitForTimeout(300); check(`${name}: Enter opens it`, (await items(p)).length > 3, (await items(p)).length); await shot('keys'); await p.keyboard.press('Escape'); await p.waitForTimeout(300)
    await title.dblclick(); await p.waitForTimeout(500); const field = p.locator('[name="conversation-title"]'); check(`${name}: a double click opens the name`, (await field.count()) === 1 && (await items(p)).length === 0, [await field.count(), await items(p)]); await shot('details')
    await p.keyboard.press('Escape'); await p.waitForTimeout(400); check(`${name}: and Escape is back on the title`, await title.evaluate((e) => e === document.activeElement), await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)))
  }
  await (phone ? title.tap() : title.click()); await p.waitForTimeout(300); await p.getByRole('menuitem', { name: /^Pin/ }).click(); await p.waitForTimeout(400); await shot('pinned')
  await (phone ? title.tap() : title.click()); await p.waitForTimeout(300); const pinned = await items(p); check(`${name}: pinned: Unpin, and why it can't settle`, pinned.some((x) => /^Unpin/.test(x)) && pinned.some((x) => /^Settle[\s\S]*Unpin it first/.test(x)), pinned); await shot('menu-pinned')
  await p.getByRole('menuitem', { name: /^Unpin/ }).click(); await p.waitForTimeout(300); const before = await title.innerText()
  await (phone ? title.tap() : title.click()); await p.waitForTimeout(300); await p.getByRole('menuitem', { name: /^Settle/ }).click(); await p.waitForTimeout(500); await shot('settled'); check(`${name}: settled, and on to the next`, (await title.innerText()) !== before, await title.innerText())
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); check(`${name}: nothing sticks out`, wide <= 0, wide); check(`${name}: no errors`, errors.length === 0, errors)
})
