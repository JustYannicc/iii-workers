// A chat is dragged onto another project with a real mouse, taken back, and moved by the menu's dialog.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { chromium } from '@playwright/test'
const url = process.env.PAGE_URL, shots = process.env.SHOTS
const engine = `ws://127.0.0.1:${Number(new URL(url).port) - 3}`
const call = (fn, args) => JSON.parse(execFileSync(process.env.III_BIN, ['call', '--engine', engine, fn, '--json', JSON.stringify(args)], { encoding: 'utf8', timeout: 15_000 }))
let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(52), JSON.stringify(v)) }
const root = '/tmp/n18-move', at = {}
for (const [name, color] of [['Harbor', 'blue'], ['Orchard', 'green'], ['Café am See', 'rose']]) {
  const folder = `${root}/${color}`; mkdirSync(folder, { recursive: true })
  const got = call('harness::projects::create', { name, color, folders: [folder] }); at[name] = got.project?.id ?? got.id
}
const chats = [['pier', 'Paint the pier', 'Harbor'], ['ropes', 'Order new ropes', 'Harbor'], ['gate', 'Choose a tree for the gate', 'Orchard'], ['loose', 'Look up the word for low tide', null]]
for (const [id, title, project] of chats) call('session::ensure', { session_id: `move-${id}`, title, metadata: { surface: 'console', title_manual: true, ...(project ? { project_id: at[project] } : {}) } })
for (const [id] of chats) call('session::append', { session_id: `move-${id}`, message: { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: Date.now() } })
const where = async (id, want) => { let now; for (let i = 0; i < 20; i++) { const got = call('session::get', { session_id: `move-${id}` }); now = (got.session ?? got.meta ?? got).metadata?.project_id; if (now === want) break; await new Promise((r) => setTimeout(r, 250)) } return now }
const browser = await chromium.launch(), problems = []
for (const [name, options] of [['dark', { colorScheme: 'dark' }], ['light', { colorScheme: 'light' }], ['phone', { colorScheme: 'light', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]]) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, ...options })
  const p = await c.newPage(); p.setDefaultTimeout(8_000); p.on('pageerror', (e) => problems.push(e.message.slice(0, 200)))
  await p.goto(url, { timeout: 90_000 }); await p.getByLabel('message composer').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(2500)
  if (name === 'phone') { await p.getByRole('button', { name: /show chats/i }).first().click(); await p.waitForTimeout(900) }
  const row = (title) => p.getByLabel(`open ${title}`, { exact: true }).first()
  const clip = async (to) => { const b = await p.locator('.conversation-list-scroll').first().boundingBox(); await p.screenshot({ path: `${shots}/move-${name}-${to}.png`, clip: { x: b.x, y: b.y, width: b.width, height: b.height } }) }
  const undo = p.locator('[data-undo-notice]')
  if (name !== 'phone') {
    const grab = async (title, onto, then) => {
      const from = await row(title).boundingBox(), to = await onto.boundingBox()
      await p.mouse.move(from.x + 90, from.y + from.height / 2); await p.mouse.down()
      await p.mouse.move(from.x + 95, from.y + from.height / 2 + 8, { steps: 3 }); await p.waitForTimeout(150)
      await p.mouse.move(to.x + 90, to.y + to.height / 2, { steps: 12 }); await p.waitForTimeout(250)
      const lit = await p.locator('[data-drop-here] :is(.conversation-project-header, .conversation-group-header)').allInnerTexts()
      await then?.(); await p.mouse.up(); await p.waitForTimeout(500); return lit
    }
    const heading = (id) => p.locator(`[data-chat-project="${id}"]`)
    let lit = await grab('Paint the pier', heading(at.Orchard), () => clip('over-the-heading'))
    check(`${name}: the heading it is over is marked`, lit.length === 1 && /Orchard/.test(lit[0]), lit)
    check(`${name}: dropped, it is in Orchard`, (await where('pier', at.Orchard)) === at.Orchard, await undo.innerText()); await clip('moved')
    await undo.getByRole('button', { name: 'Undo' }).click()
    check(`${name}: undone, it is in Harbor`, (await where('pier', at.Harbor)) === at.Harbor, null)
    lit = await grab('Order new ropes', row('Choose a tree for the gate'))
    check(`${name}: between Orchard's chats too`, (await where('ropes', at.Orchard)) === at.Orchard, lit)
    await undo.getByRole('button', { name: 'Undo' }).click(); await where('ropes', at.Harbor)
    lit = await grab('Paint the pier', row('Look up the word for low tide'))
    check(`${name}: over "No project" it leaves its own`, (await where('pier', 'none')) === 'none', [lit, await undo.innerText()])
    await undo.getByRole('button', { name: 'Undo' }).click(); await where('pier', at.Harbor)
  }
  if (name === 'phone') await p.getByLabel('more actions for Paint the pier').click(); else await row('Paint the pier').click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Move to project…' }).click()
  const box = p.getByRole('dialog'); await box.waitFor(); await p.waitForTimeout(400)
  await p.screenshot({ path: `${shots}/move-${name}-dialog.png` })
  await box.getByPlaceholder('Search projects').fill('cafe'); await p.waitForTimeout(200)
  check(`${name}: "cafe" finds Café am See alone`, (await box.locator('ul button').count()) === 1, await box.locator('ul').innerText())
  await p.screenshot({ path: `${shots}/move-${name}-search.png` })
  await box.getByPlaceholder('Search projects').press('Enter'); await box.waitFor({ state: 'hidden' })
  check(`${name}: Enter moves it there`, (await where('pier', at['Café am See'])) === at['Café am See'], await undo.innerText())
  check(`${name}: the keyboard is on Undo`, await undo.getByRole('button', { name: 'Undo' }).evaluate((e) => e === document.activeElement), null)
  await p.keyboard.press('Enter'); check(`${name}: and takes it back`, (await where('pier', at.Harbor)) === at.Harbor, null)
  await c.close()
}
check('no errors on the page', problems.length === 0, [...new Set(problems)])
await browser.close(); rmSync(root, { recursive: true, force: true }); process.exit(bad ? 1 : 0)
