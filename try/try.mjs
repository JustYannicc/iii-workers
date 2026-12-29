// What a reload must not lose, in one browser at one size. PAGE OUT chromium|firefox|webkit desktop|phone; TRY_ENGINE
import * as playwright from '@playwright/test'
import { registerWorker } from 'iii-sdk'
const [url, out, name, size] = process.argv.slice(2), phone = size === 'phone'
let bad = 0
const check = (what, ok, more = '') => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'BAD '} ${what}${more && !ok ? ` | ${more}` : ''}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await sleep(150) } return false }
const iii = registerWorker(process.env.TRY_ENGINE, { workerName: 'browser-try' })
const browser = await playwright[name].launch()
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, ...(name === 'firefox' ? {} : { isMobile: true }) } : { viewport: { width: 1280, height: 900 } })
const p = await context.newPage(); p.setDefaultTimeout(15000)
const errors = []; p.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
// What the page asks the engine for is held while it names one of these.
let hold = null, answers = null, held = 0; const ids = new Set()
await p.routeWebSocket(/./, (ws) => {
  const server = ws.connectToServer()
  ws.onMessage((m) => { const t = String(m); if (hold && t.includes('"invokefunction"') && t.includes(hold)) { held += 1; return } if (answers && t.includes(answers)) { const id = /"invocation_id":"([^"]+)"/.exec(t)?.[1]; if (id) ids.add(id) } server.send(m) })
  server.onMessage((m) => { const t = String(m); if ([...ids].some((id) => t.includes(id))) { held += 1; return } ws.send(m) })
})
const shot = (n) => p.screenshot({ path: `${out}/${name}-${size}-${n}.png` }).catch(() => {})
const s = (await iii.call({ function_id: 'harness::send', payload: { model: 'claude-made-up', provider: 'anthropic', message: 'Orchard', idempotency_key: 'k1' } })).session_id
const box = p.getByLabel('message composer').locator('visible=true').first(), strip = p.locator('section[aria-label="queued messages"]'), mine = p.locator('article[data-message-role="user"]')
const press = (l, more) => (phone ? l.tap(more) : l.click(more))
// Behind the words: a click on a file's chip selects it, and typing would replace it.
const enter = async () => { const { width, height } = await box.boundingBox(); await press(box, { position: { x: width - 8, y: height - 8 } }) }
const open = async () => {
  await p.waitForTimeout(2500)
  if (!(await mine.count())) {
    const row = p.getByText(/^(s_|The orchard|Orchard)/).locator('visible=true').first()
if (phone) await press(p.getByRole('button', { name: 'show chats', exact: true }))
    await row.waitFor({ timeout: 30000 }); await (phone ? row.tap() : row.click({ position: { x: 12, y: 6 } }))
  }
  await mine.first().waitFor(); await box.waitFor({ timeout: 45000 }); await p.waitForTimeout(1200)
}
const reload = async () => { await p.reload({ waitUntil: 'domcontentloaded' }); hold = answers = null; ids.clear(); await open() }
const words = async () => (await box.innerText()).replace(/\s+/g, ' ').trim()
const path = async () => (await iii.call({ function_id: 'session::messages', payload: { session_id: s, include_custom: true } })).messages
const chat = async () => (await path()).filter((e) => e.message?.role === 'user').map((e) => (e.message.content ?? []).map((b) => b.text ?? '').join(' ').slice(0, 80))
const times = (list, t) => list.filter((x) => x.includes(t)).length
const status = () => iii.call({ function_id: 'harness::status', payload: { session_id: s, verbose: true } })
const queue = async () => ((await status())?.queued ?? []).map((r) => `${r.held ? `held(${r.held_for}) ` : ''}${r.message.content[0].text}`)
const works = async () => (await status())?.status === 'running'
const rests = () => until(async () => !(await works()) && (await queue()).length === 0, 90000)
const write = async (text) => { await enter(); await p.keyboard.press('Control+End'); await p.keyboard.type(text, { delay: 25 }); if (process.env.ONLY) console.log(`     typed: ${JSON.stringify(await words())}`) }
const clear = async () => { await enter(); for (let i = 0; i < 4 && (await words()); i++) { await p.keyboard.press(i % 2 ? 'Meta+a' : 'Control+a'); await p.keyboard.press('Backspace'); await p.waitForTimeout(150) } check('the box can be emptied', (await words()) === '', await words()) }
// WebKit here loses the click after a tap whose pointerdown is cancelled, as the toolbar's is.
const sendButton = () => p.getByLabel(/^(send|steer|queue) message$/).locator('visible=true').first()
const go = () => (!phone ? p.keyboard.press('Enter') : name === 'webkit' ? sendButton().click() : sendButton().tap())
const send = async (text) => { await write(text); await go(); await p.waitForTimeout(500) }
const attach = async (n) => { await p.locator('.composer-shell input[type=file]').first().setInputFiles({ name: n, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4 ${n}`) }); await p.waitForTimeout(600) }
const withFile = async (n) => check(`${n} is in the box when it is sent`, (await words()).includes(n), await words())
const once = (text, t) => text.split(t).length === 2
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const part = async (what, f) => { if (only && what !== 'open' && !only.test(what)) return; console.log(`-- ${what}`); try { await f() } catch (e) { bad += 1; console.log(`BAD  stopped at: ${String(e).slice(0, 400)}`); await shot(`failed-${what.replace(/\W+/g, '-')}`); hold = answers = null; ids.clear(); await rests(); await p.goto(url).catch(() => {}); await open().catch(() => {}); await clear().catch(() => {}) } }

await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
await part('open', async () => { await open(); await send('Good morning'); check('a message goes out', await until(async () => times(await chat(), 'Good morning') === 1)); await rests(); await sleep(1000) })

await part('Send by tap', async () => {
  await p.evaluate(() => { window.seen = []; for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'click']) addEventListener(t, (e) => { const b = e.target.closest?.('button'); window.seen.push(`${t}${b ? ` on ${b.getAttribute('aria-label')}` : ` on ${e.target.tagName}`}`); if (t === 'pointerdown') setTimeout(() => window.seen.push(`(pointerdown cancelled: ${e.defaultPrevented})`)) }, true) })
  const seen = async () => p.evaluate(() => window.seen.splice(0).join(', '))
  const over = () => sendButton().evaluate((b) => { const r = b.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { size: [r.width, r.height], at: [Math.round(r.x), Math.round(r.y)], onTop: b.contains(at) ? 'the button' : at?.outerHTML.slice(0, 160) } })
  const tryIt = async (what, how) => { await clear(); await write(what); console.log(`     ${JSON.stringify(await over())}`); await seen(); await how(); await p.waitForTimeout(1500); const sent = times(await chat(), what) === 1; console.log(`     ${what}: ${sent ? 'SENT' : 'NOT SENT'} | ${await seen()}`); await rests(); return sent }
  await tryIt('by tap', () => sendButton().tap()); await tryIt('by click', () => sendButton().click())
  await p.evaluate(() => { const was = PointerEvent.prototype.preventDefault; PointerEvent.prototype.preventDefault = function () { if (this.type !== 'pointerdown') was.call(this) } })
  await tryIt('by tap with the pointer left alone', () => sendButton().tap())
})
const real = errors.filter((e) => !e.includes('ResizeObserver loop')); check('no page errors', real.length === 0, real.join(' / '))
await browser.close(); console.log(`${name} ${size}: ${bad ? `${bad} BAD` : 'ALL GOOD'}`); process.exit(bad ? 1 : 0)
