// An agent arranges the rows: shown where its chat is open, never the status out of sight, taken back and kept.
import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'
const url = process.env.PAGE_URL, shots = process.env.SHOTS
const engine = `ws://127.0.0.1:${Number(new URL(url).port) - 3}`
const call = (fn, args) => JSON.parse(execFileSync(process.env.III_BIN, ['call', '--engine', engine, fn, '--json', JSON.stringify(args)], { encoding: 'utf8', timeout: 15_000 }))
const attempt = (fn, args) => { try { return call(fn, args) } catch (e) { return { refused: String(e.stderr || e.stdout || e.message).replace(/\s+/g, ' ').slice(0, 400) } } }
let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(64), JSON.stringify(v)?.slice(0, 500)) }
const step = async (n, run) => { try { await run() } catch (e) { check(n, false, String(e.message).split('\n').slice(0, 3).join(' ')) } }
const link = (n) => ({ id: `pull_request:github.com/acme/harbor#${n}`, kind: 'pull_request', provider: 'github', host: 'github.com', scope: 'acme/harbor', key: `${n}`, label: `#${n}`, url: `https://github.com/acme/harbor/pull/${n}`, title: 'Offline sync', state: { category: 'open' } })
const issue = { ...link(77), id: 'issue:github.com/acme/harbor#77', kind: 'issue', url: 'https://github.com/acme/harbor/issues/77', title: 'Paint peels' }
for (const [id, title, meta] of [['pier', 'Paint the pier', { linked_items: [link(482), issue] }], ['ropes', 'Order new ropes', {}], ['coat', 'Second coat', { parent_session_id: 'arr-pier' }]]) {
  call('session::ensure', { session_id: `arr-${id}`, title, metadata: { surface: 'console', title_manual: true, ...meta } })
  call('session::append', { session_id: `arr-${id}`, message: { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: Date.now() } })
}
const arrange = (chat, args) => attempt('ade::chat-rows::arrange', { session_id: `arr-${chat}`, ...args })
const browser = await chromium.launch(), problems = []
const open = async (chat, options) => {
  const c = await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2, colorScheme: 'dark', ...options })
  const p = await c.newPage(); p.setDefaultTimeout(8_000); p.on('pageerror', (e) => problems.push(e.message.slice(0, 200)))
  if (options?.stored) await c.addInitScript((all) => { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, JSON.stringify(v)) }, options.stored)
  await p.goto(url, { timeout: 90_000 }); await p.getByLabel('message composer').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(2000)
  if (options?.isMobile) { await p.getByRole('button', { name: /show chats/i }).first().click(); await p.waitForTimeout(700) }
  await p.getByLabel(`open ${chat}`).first().click(); await p.waitForTimeout(700); return p
}
const top = (p) => p.locator('[data-conversation-id="arr-pier"] [data-row-line="top"]').innerText().then((t) => t.replace(/\s+/g, ' '))
const until = async (read, ok) => { let v; for (let i = 0; i < 24; i++) { v = await read(); if (ok(v)) break; await new Promise((r) => setTimeout(r, 250)) } return v }
const rows = (p) => p.getByRole('region', { name: 'Chat rows arranged by an agent' }).filter({ visible: true })
const look = (p) => p.getByRole('region', { name: 'Look changed by an agent' }).filter({ visible: true })
const wide = await open('Paint the pier'), other = await open('Order new ropes')
const before = await top(wide); check('at first the pull request is not on top', !/482/.test(before), before)

await step('refused', async () => {
  const status = arrange('pier', { items: [{ item: 'status', line: 'hidden' }] })
  check('the status is no item an agent has', /CHAT_ROWS_INVALID/.test(status.refused) && /`time`/.test(status.refused), status)
  const title = arrange('pier', { items: [{ item: 'title', line: 'hidden' }] }); check('and the title', /CHAT_ROWS_INVALID/.test(title.refused), title)
})
await step('top', async () => {
  const got = arrange('pier', { items: [{ item: 'pull_request', line: 'top' }] })
  check('the agent hears that it is shown', got.shown === true && got.changed === true && /Undo/.test(got.note), got)
  const now = await until(() => top(wide), (t) => /482/.test(t)); check('the pull request is on top where its chat is open', /482/.test(now), now)
  check('nothing moves in a browser with another chat', !/482/.test(await top(other)), await top(other))
  await wide.screenshot({ path: `${shots}/1-rows.png` })
})
await step('undo', async () => {
  await rows(wide).getByRole('button', { name: 'Undo' }).click()
  const now = await until(() => top(wide), (t) => t === before); check('Undo brings back what was there', now === before && (await rows(wide).count()) === 0, now)
})
await step('both', async () => {
  arrange('pier', { items: [{ item: 'pull_request', line: 'top' }] })
  await until(() => top(wide), (t) => /482/.test(t))
  const theme = attempt('ade::themes::set', { session_id: 'arr-pier', name: 'Harbor night', dark: { background: '#101820', primary: '#4fb3bf' } })
  check('a look beside it', theme.shown === true, theme)
  await until(() => look(wide).count(), (n) => n === 1)
  check('both Undos are on the screen', (await look(wide).count()) === 1 && (await rows(wide).count()) === 1, [await look(wide).count(), await rows(wide).count()])
  await wide.screenshot({ path: `${shots}/2-both-wide.png` })
  await wide.setViewportSize({ width: 1100, height: 860 }); await wide.waitForTimeout(500)
  check('and in a narrower window', (await look(wide).count()) === 1 && (await rows(wide).count()) === 1, null)
  await wide.screenshot({ path: `${shots}/3-both-notes.png` })
  await look(wide).getByRole('button', { name: 'Undo' }).focus(); await wide.keyboard.press('Enter'); await wide.waitForTimeout(400)
  const at = await wide.evaluate(() => document.activeElement?.closest('section')?.getAttribute('aria-label') ?? document.activeElement?.tagName)
  check('the keyboard goes on to the one that is left', at === 'Chat rows arranged by an agent', at)
  await wide.setViewportSize({ width: 1440, height: 860 })
})
await step('keep', async () => {
  await rows(wide).getByRole('button', { name: 'Keep' }).click(); await wide.reload(); await wide.getByLabel('message composer').first().waitFor(); 
  const now = await until(() => top(wide).catch(() => ''), (t) => /482/.test(t)); check('kept, it is there after a reload, without a note', /482/.test(now) && (await rows(wide).count()) === 0, now)
})
await step('limit', async () => {
  const fourth = arrange('pier', { same_height: true }), fifth = arrange('pier', { same_height: false })
  check('four changes a minute, looks and rows together', fourth.shown === true && /CHAT_ROWS_TOO_MANY/.test(fifth.refused), [fourth.note, fifth])
})
// The worst an agent can do, on a chat that waits for an approval: its status stays whole in the corner.
await step('worst', async () => {
  await new Promise((r) => setTimeout(r, 61_000))
  const got = arrange('pier', { items: ['pull_request', 'title', 'project_icon', 'project_name', 'issues', 'sub_agents', 'harness', 'time'].map((item) => ({ item, line: 'middle' })) }); check('everything on one line', got.shown === true, got.note)
  await wide.waitForTimeout(800)
  const seen = await wide.locator('[data-conversation-id="arr-pier"]').evaluate((r) => { const o = r.getBoundingClientRect(), t = r.querySelector('[data-row-title]').getBoundingClientRect(), s = r.querySelector('[data-row-time]').getBoundingClientRect(); return { title: Math.round((100 * t.width) / o.width), corner: Math.round(o.right - s.right), top: Math.round(s.top - o.top), cut: !!r.querySelector('[data-row-time]').closest('.overflow-x-clip') } })
  check('the title keeps half its line, the corner is there', seen.title >= 40 && !seen.cut && seen.top < 24, seen)
  await wide.screenshot({ path: `${shots}/5-worst.png` })
  await rows(wide).getByRole('button', { name: 'Undo' }).click()
})
// Everything that doesn't shrink in front of the title, beside the status: what of the title is really to be seen.
await step('in front of the title', async () => {
  await new Promise((r) => setTimeout(r, 61_000))
  const got = arrange('pier', { items: [...['project_icon', 'project_name', 'pull_request', 'issues', 'harness', 'sub_agents', 'title'].map((item) => ({ item, line: 'top' }))] }); check('all of it in front of the title', got.shown === true, got.note)
  await wide.waitForTimeout(800)
  const seen = () => wide.locator('[data-conversation-id="arr-pier"] [data-row-title]').evaluate((t) => { let { left, right } = t.getBoundingClientRect(); const own = right - left; for (let e = t.parentElement; e; e = e.parentElement) if (getComputedStyle(e).overflowX !== 'visible') { const b = e.getBoundingClientRect(); left = Math.max(left, b.left); right = Math.min(right, b.right) } const line = t.parentElement.getBoundingClientRect().width; return { own: Math.round(own), seen: Math.round(right - left), line: Math.round(line) } })
  const now = await seen(); check('half of the line is the title, and it is to be seen', now.seen >= now.line / 2 - 6, now)
  // As narrow as beside "Approval" in the narrowest list.
  await wide.locator('[data-conversation-id="arr-pier"] [data-row-title]').evaluate((t) => { t.parentElement.style.maxWidth = '107px' })
  const tight = await seen(); check('also in 107 px', tight.seen >= 40, tight)
  await wide.screenshot({ path: `${shots}/6-in-front.png` })
  await rows(wide).getByRole('button', { name: 'Undo' }).click()
})
await step('compact', async () => {
  const p = await open('Paint the pier', { stored: { 'iii-chat-list-view': { rows: 'compact' }, 'iii-chat-pinned': ['arr-pier'], 'iii-chat-tree-inactive-shown': ['arr-pier'] } })
  const row = p.locator('[data-conversation-id="arr-pier"]').first(); check('it is compact', (await row.getAttribute('data-row-variant')) === 'folder' || (await row.locator('[data-row-variant="folder"]').count()) > 0, null)
  const caret = p.getByRole('button', { name: /(expand|collapse) sub-agents/ }).first(); check('it has a caret', (await caret.count()) === 1, null)
  const fits = async () => { const [c, r] = [await caret.boundingBox(), await row.boundingBox()]; return { caret: Math.round(c.x + c.width), row: Math.round(r.x + r.width) } }
  const rest = await fits(); await row.hover(); await p.waitForTimeout(400); const over = await fits()
  check('the caret stays in the row, at rest and under the pointer', rest.caret <= rest.row && over.caret <= over.row, [rest, over])
  await p.screenshot({ path: `${shots}/7-compact.png` }); await p.context().close()
})
await step('phone', async () => {
  await new Promise((r) => setTimeout(r, 61_000)); await wide.context().close(); await other.context().close()
  const p = await open('Paint the pier', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const got = arrange('pier', { items: [{ item: 'issues', line: 'hidden' }], title_wraps: true }); check('a phone takes it too', got.shown === true, got)
  attempt('ade::themes::set', { session_id: 'arr-pier', name: 'Harbor dusk', dark: { background: '#101820', primary: '#4fb3bf' } }); await p.waitForTimeout(1200)
  const box = (l) => l.evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return [b.innerText, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }))
  const buttons = await box(p.locator('section[aria-label*="by an agent"] button').filter({ visible: true })); check('two notes, their buttons on the screen', buttons.length === 4 && buttons.every((b) => b[1] >= 0 && b[1] + b[3] <= 390), buttons)
  await p.screenshot({ path: `${shots}/4-phone.png` })
})
// Both changes open over a chat that waits for an approval, in a low window: nothing may stand on its buttons.
await step('approval', async () => {
  const model = call('router::models::list', {}).models.find((m) => /astra/.test(m.id))
  attempt('session::ensure', { session_id: 'arr-dock', title: 'Paint the dock', metadata: { surface: 'console', title_manual: true, model: `${model.provider}::${model.id}` } })
  const sent = attempt('harness::send', { session_id: 'arr-dock', message: 'call harbor::paint {"boat":"Anna"}', model: model.id, provider: model.provider, options: { functions: { allow: ['harbor::paint'] } }, idempotency_key: 'arr-dock' })
  if (sent.refused) check('sent', false, sent)
  await new Promise((r) => setTimeout(r, 58_000))
  const p = await open('Paint the dock', { viewport: { width: 1280, height: 600 } })
  await p.locator('[data-approval-actions]').waitFor({ timeout: 20_000 })
  arrange('dock', { items: [{ item: 'pull_request', line: 'top' }], title_wraps: true })
  attempt('ade::themes::set', { session_id: 'arr-dock', name: 'Harbor dawn', dark: { background: '#101820', primary: '#4fb3bf' } }); await p.waitForTimeout(1000)
  const covered = () => p.locator('[data-approval-actions] button').evaluateAll((all) => all.map((b) => { b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return [b.innerText, b.contains(at) ? 'free' : `covered by ${at?.closest('section')?.getAttribute('aria-label') ?? at?.tagName}`] }))
  const lines = () => p.locator('section[aria-label*="by an agent"]').filter({ visible: true }).evaluateAll((l) => l.map((s) => { const r = s.getBoundingClientRect(), t = s.querySelector('p'); return { of: s.getAttribute('aria-label'), top: Math.round(r.top), right: Math.round(r.right), wide: Math.round(r.width), text: t.innerText, cut: t.scrollHeight > t.clientHeight + 1, buttons: [...s.querySelectorAll('button')].map((b) => { const o = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(o.x + o.width / 2, o.y + o.height / 2)) }) } }))
  for (const width of [1280, 1100, 800]) {
    await p.setViewportSize({ width, height: 600 }); await p.waitForTimeout(500)
    const now = await covered(), two = await lines()
    check(`${width} x 600: the approval's buttons are free`, now.length >= 2 && now.every(([, how]) => how === 'free'), now)
    check(`${width} x 600: both answers are there, whole`, two.length === 2 && two.every((l) => !l.cut && l.buttons.length === 2 && l.buttons.every(Boolean)) && (width < 1280 || two.every((l) => l.top < 48)), two)
    if (width === 1280) check('and the tab beside them', await p.getByRole('tab').first().evaluate((t) => t.getBoundingClientRect().width > 60).catch((e) => String(e.message).slice(0, 80)) === true, await p.locator('header').first().evaluate((h) => [h.scrollWidth, h.clientWidth]))
    await p.screenshot({ path: `${shots}/8-approval-${width}.png` })
  }
  await p.context().close()
})
await step('nobody', async () => { const got = arrange('nowhere', { reset: true }); check('nobody has that chat open: it says so', got.shown === false && /No open window/.test(got.note), got) })
check('no errors on the page', problems.length === 0, [...new Set(problems)])
await browser.close(); process.exit(bad ? 1 : 0)
