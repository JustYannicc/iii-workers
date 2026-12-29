const PAGE = 'folder'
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
const now = (p, id) => p.evaluate((i) => { const c = window.chatNow(i); return [c.projectId, c.workingDir] }, id)
await each([['dark', '', 1080, 700], ['light', 'theme=light', 1080, 700], ['phone', '', 390, 780, true]], async (name, q, w, h, phone) => {
  const { p, errors, shot } = await open(name, q, w, h, phone); const press = (l) => (phone ? l.tap() : l.click())
  await p.locator('h2').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(900); await shot('rest')
  if (phone) { await p.locator('header button, button').first().tap(); await p.waitForTimeout(500); await shot('list') }
  const ask = async (id) => { const row = p.locator(`[data-conversation-id="${id}"]`); if (phone) await row.locator('button').last().tap(); else await row.click({ button: 'right' }); await p.waitForTimeout(350); await press(p.getByRole('menuitem', { name: /^Move to project/ })); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(350) }
  const box = p.getByRole('checkbox', { name: /Also work in the project/ })
  await ask('node'); check(`${name}: none for a chat whose agent doesn't follow`, (await box.count()) === 0, await box.count()); await p.keyboard.press('Escape'); await p.waitForTimeout(350)
  await ask('quick'); check(`${name}: there, and off`, (await box.count()) === 1 && !(await box.isChecked()), await box.count()); await shot('off')
  await press(box); await p.waitForTimeout(250); await shot('on'); const text = await p.getByRole('dialog').innerText(); check(`${name}: it says where the chat goes on`, /goes on in the project’s folder/.test(text), text.slice(0, 220))
  await press(p.getByRole('dialog').getByRole('button', { name: /gone/ })); await p.waitForTimeout(600); await shot('missing'); check(`${name}: a folder that isn't there moves nothing`, (await now(p, 'quick'))[0] === 'harbor' && (await p.getByRole('alert').count()) > 0, [await now(p, 'quick'), await p.getByRole('alert').allInnerTexts()])
  await press(p.getByRole('dialog').getByRole('button', { name: /fieldnotes/ })); await p.waitForTimeout(1500); await shot('moved'); const title = p.locator('h2', { hasText: 'quickstart' }); check(`${name}: moved, opened, and in the new folder`, JSON.stringify(await now(p, 'quick')) === JSON.stringify(['fieldnotes', '/home/me/fieldnotes']) && (await title.count()) === 1, [await now(p, 'quick'), await title.count()])
  const undo = p.getByRole('button', { name: /undo/i }).first(); check(`${name}: Undo is in reach`, await undo.isVisible(), await undo.count()); await press(undo); await p.waitForTimeout(1500); check(`${name}: Undo takes both back`, JSON.stringify(await now(p, 'quick')) === JSON.stringify(['harbor', '/home/me/harbor']), await now(p, 'quick')); await shot('undone')
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); check(`${name}: nothing sticks out`, wide <= 0, wide); check(`${name}: no errors`, errors.length === 0, errors)
})
