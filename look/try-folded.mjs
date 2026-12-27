// Folded projects and "N more" say what the chats they hide say.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { chromium } from '@playwright/test'
const url = process.env.PAGE_URL, shots = process.env.SHOTS
const engine = `ws://127.0.0.1:${Number(new URL(url).port) - 3}`
const call = (fn, args) => JSON.parse(execFileSync(process.env.III_BIN, ['call', '--engine', engine, fn, '--json', JSON.stringify(args)], { encoding: 'utf8', timeout: 15_000 }))
const attempt = (fn, args) => { try { return call(fn, args) } catch (e) { return { error: String(e.stderr || e.message).slice(0, 300) } } }
const say = (n, v) => console.log(n.padEnd(34), JSON.stringify(v))
let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; say(`${ok ? 'ok ' : 'BAD'} ${n}`, v) }
const model = call('router::models::list', {}).models.find((m) => /astra/.test(m.id))
const root = '/tmp/n18-acme', projects = {}
for (const [name, color] of [['Harbor', 'blue'], ['Orchard and the long lane behind it', 'green']]) {
  const folder = `${root}/${color}`; mkdirSync(folder, { recursive: true })
  const got = attempt('harness::projects::create', { name, color, folders: [folder] })
  projects[name] = { id: got.project?.id ?? got.id, folder }
}
const [harbor, orchard] = Object.values(projects)
// The one that asks is the oldest, so it stands behind "1 more".
const chats = [['ask me when the tide turns', 'Check the tide table', harbor], ['hello one', 'Shorten the ferry timetable', harbor], ['hello two', 'Paint the pier', harbor], ['hello three', 'Order new ropes', harbor],
  ['ask me which tree', 'Choose a tree for the gate', orchard], ['hello four', 'Translate the picking guide', orchard]]
for (const [i, [text, title, project]] of chats.entries()) {
  const id = `fold-${i}`
  attempt('session::ensure', { session_id: id, title, metadata: { surface: 'console', title_manual: true, model: `${model.provider}::${model.id}`, project_id: project.id, fs_scope: { root: project.folder } } })
  const sent = attempt('harness::send', { session_id: id, message: text, model: model.id, provider: model.provider, options: { functions: { allow: ['harness::ask'] } }, idempotency_key: `fold-${i}` })
  if (sent.error) say(`send ${i}`, sent)
  await new Promise((r) => setTimeout(r, 1500))
}
await new Promise((r) => setTimeout(r, 4000))
const browser = await chromium.launch(), problems = []
const status = (p) => p.locator('[data-heading-status]').evaluateAll((l) => l.map((e) => { const b = e.closest('button') ?? e.parentElement, r = e.getBoundingClientRect(), o = b.getBoundingClientRect(); return { of: b.innerText.replace(/\s+/g, ' '), says: e.innerText.trim(), inside: r.right <= o.right + 1 && r.left >= o.left, height: Math.round(o.height), name: Math.round([...b.querySelectorAll('.truncate')][0]?.getBoundingClientRect().width ?? 0) } }))
for (const [name, options] of [['dark', { colorScheme: 'dark' }], ['phone', { colorScheme: 'light', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]]) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, ...options })
  const p = await c.newPage(); p.setDefaultTimeout(8_000); p.on('pageerror', (e) => problems.push(e.message.slice(0, 200)))
  await p.goto(url, { timeout: 90_000 }); await p.getByLabel('message composer').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(3000)
  if (name === 'phone') { await p.getByRole('button', { name: /show chats/i }).first().click(); await p.waitForTimeout(900) }
  const clip = async (to) => { const b = await p.locator('.conversation-list-scroll').first().boundingBox(); await p.screenshot({ path: `${shots}/folded-${name}-${to}.png`, clip: { x: b.x, y: b.y, width: b.width, height: Math.min(b.height, 560) } }) }
  const open = await status(p)
  check(`${name}: "1 more" speaks for the hidden one`, open.length === 1 && /1 more/.test(open[0].of) && /Input/.test(open[0].says), open)
  await clip('open')
  for (const project of Object.keys(projects)) await p.getByRole('button', { name: new RegExp(`^${project}`) }).first().click()
  // Off the heading: its buttons would stand where the status is.
  if (name === 'dark') await p.mouse.move(900, 400)
  await p.waitForTimeout(700)
  const folded = await status(p)
  check(`${name}: both folded projects say it`, folded.length === 2 && folded.every((f) => /Input/.test(f.says)) && folded.every((f) => f.inside && f.name >= 40), folded)
  await clip('folded')
  if (name === 'dark') {
    await p.locator('[data-chat-project]').nth(0).hover(); await p.waitForTimeout(400); await clip('hover')
    check('heading stays one line', folded.every((f) => f.height <= 34), folded.map((f) => f.height))
  }
}
check('no errors on the page', problems.length === 0, [...new Set(problems)])
await browser.close(); rmSync(root, { recursive: true, force: true }); process.exit(bad ? 1 : 0)
