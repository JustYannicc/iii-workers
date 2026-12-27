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
for (const [id, title, meta] of [['pier', 'Paint the pier', { linked_items: [link(482)] }], ['ropes', 'Order new ropes', {}]]) {
  call('session::ensure', { session_id: `arr-${id}`, title, metadata: { surface: 'console', title_manual: true, ...meta } })
  call('session::append', { session_id: `arr-${id}`, message: { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: Date.now() } })
}
const arrange = (chat, args) => attempt('ade::chat-rows::arrange', { session_id: `arr-${chat}`, ...args })
const browser = await chromium.launch(), problems = []
const open = async (chat, options) => {
  const c = await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2, colorScheme: 'dark', ...options })
  const p = await c.newPage(); p.setDefaultTimeout(8_000); p.on('pageerror', (e) => problems.push(e.message.slice(0, 200)))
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
await step('phone', async () => {
  await new Promise((r) => setTimeout(r, 61_000)); await wide.context().close(); await other.context().close()
  const p = await open('Paint the pier', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const got = arrange('pier', { items: [{ item: 'issues', line: 'hidden' }], title_wraps: true }); check('a phone takes it too', got.shown === true, got)
  attempt('ade::themes::set', { session_id: 'arr-pier', name: 'Harbor dusk', dark: { background: '#101820', primary: '#4fb3bf' } }); await p.waitForTimeout(1200)
  const box = (l) => l.evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return [b.innerText, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }))
  const buttons = await box(p.locator('section[aria-label*="by an agent"] button').filter({ visible: true })); check('two notes, their buttons on the screen', buttons.length === 4 && buttons.every((b) => b[1] >= 0 && b[1] + b[3] <= 390), buttons)
  await p.screenshot({ path: `${shots}/4-phone.png` })
})
await step('nobody', async () => { const got = arrange('nowhere', { reset: true }); check('nobody has that chat open: it says so', got.shown === false && /No open window/.test(got.note), got) })
check('no errors on the page', problems.length === 0, [...new Set(problems)])
await browser.close(); process.exit(bad ? 1 : 0)
