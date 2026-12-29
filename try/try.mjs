// Ctrl+Enter for the first waiting message, and whose message waits. PAGE OUT chromium|firefox|webkit desktop|phone; TRY_ENGINE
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
// WebKit says so of a script the page was still loading when it was reloaded.
let leaving = false
const errors = []; p.on('pageerror', (e) => { const t = String(e).slice(0, 200); if (leaving && t.includes('Cannot load blob')) console.log(`     cut off by the reload: ${t}`); else errors.push(t) })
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
const reload = async () => { leaving = true; await p.reload({ waitUntil: 'domcontentloaded' }); leaving = false; hold = answers = null; ids.clear(); await open() }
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
const seen = async () => {
  console.log(`     the harness: ${JSON.stringify([await works(), await queue(), (await chat()).slice(-4)])}`)
  const page = p.evaluate(() => JSON.stringify([document.readyState, document.querySelector('[aria-label="message composer"]')?.innerText, document.querySelector('section[aria-label="queued messages"]')?.innerText, document.activeElement?.ariaLabel, [...document.querySelectorAll('[role=dialog],[role=menu]')].map((d) => d.innerText.slice(0, 80))]))
  console.log(`     the page: ${await Promise.race([page, sleep(5000).then(() => 'does not answer')]).catch((e) => String(e).slice(0, 200))}`)
  await p.screenshot({ path: `${out}/${name}-${size}-failed.png`, timeout: 8000 }).catch((e) => console.log(`     no picture: ${String(e).slice(0, 200)}`))
}
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const part = async (what, f) => { if (only && what !== 'open' && !only.test(what)) return; console.log(`-- ${what}`); try { await f() } catch (e) { bad += 1; console.log(`BAD  stopped at: ${String(e).slice(0, 400)}`); await seen(); await shot(`failed-${what.replace(/\W+/g, '-')}`); hold = answers = null; ids.clear(); await rests(); await p.goto(url).catch(() => {}); await open().catch(() => {}); await clear().catch(() => {}) } }

const names = () => strip.locator('li').evaluateAll((all) => all.map((row) => row.querySelector('[data-chat-name]')?.textContent ?? ''))
const hit = async (keys) => { await p.keyboard.press(keys); await p.waitForTimeout(600) }
await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }); await part('open', open)
if (!phone) await part('Ctrl+Enter', async () => {
  await send('Tell me a slow story'); await until(works); await send('Name the berries'); await send('And the plums'); await until(async () => (await queue()).length === 2, 8000)
  await write('my own words'); await enter(); await p.keyboard.press('Control+Enter'); await p.waitForTimeout(900)
  check('with words in the box it is about those', (await queue()).some((t) => t.endsWith('my own words')) && (await words()) === '', JSON.stringify([await queue(), await words()]))
  await rests(); await send('One more slow story'); await until(works); await send('Name the figs'); await send('And the dates'); await until(async () => (await queue()).length === 2, 8000)
  await p.getByRole('button', { name: /^(stop generating|stop)$/i }).locator('visible=true').first().click(); await until(async () => !(await works()), 15000); await p.waitForTimeout(800)
  check('stopped, both wait paused', JSON.stringify(await queue()) === JSON.stringify(['held(stop) Name the figs', 'held(stop) And the dates']), JSON.stringify(await queue()))
  await p.mouse.move(400, 300); await box.click({ position: { x: 24, y: 14 } }); await hit('Control+Enter'); await until(async () => times(await chat(), 'Name the figs') === 1, 8000)
  check('from an empty box the first one goes, alone', times(await chat(), 'Name the figs') === 1 && JSON.stringify(await queue()) === JSON.stringify(['held(stop) And the dates']), JSON.stringify([await queue(), (await chat()).slice(-3)]))
  await until(async () => !(await works())); await hit('Control+Enter'); check('and then the next', await until(async () => times(await chat(), 'And the dates') === 1, 8000)); await rests()
})
await part('another chat queues a message', async () => {
  await send('A slow story again'); await until(works); await send('My own one')
  const other = (await iii.call({ function_id: 'harness::send', payload: { model: 'claude-made-up', provider: 'anthropic', message: `Tell ${s}: Tests are green`, idempotency_key: 'k2', options: { functions: { allow: ['harness::send'] } } } })).session_id
  const there = await until(async () => (await queue()).length === 2, 12000); check('it waits in the queue', there, JSON.stringify(await queue()))
  const senders = ((await status())?.queued ?? []).map((row) => row.sender?.session_id ?? null); check('the harness knows which chat sent it', JSON.stringify(senders) === JSON.stringify([null, other]), JSON.stringify(senders))
  await until(async () => (await names())[1], 8000); check('its name stands above it, and above mine none', (await names())[0] === '' && (await names())[1].length > 0, JSON.stringify(await names())); console.log(`     ${JSON.stringify(await names())}`); await shot('who')
  await p.getByRole('button', { name: /^(stop generating|stop)$/i }).locator('visible=true').first().click(); await until(async () => !(await works()), 15000); await p.waitForTimeout(1200)
  check('Stop leaves it in the queue, paused, and not in my message box', (await queue()).includes('held(stop) Tests are green') && !(await words()).includes('Tests are green') && times(await chat(), 'Tests are green') === 0, JSON.stringify([await queue(), await words()])); await shot('stopped')
  await strip.locator('[data-chat-name]').first().click(); check('the name opens that chat', await until(async () => (await p.locator(`[data-chat-session-id="${other}"]`).count()) > 0, 8000)); await shot('opened')
})
const real = errors.filter((e) => !e.includes('ResizeObserver loop')); check('no page errors', real.length === 0, real.join(' / '))
await browser.close(); console.log(`${name} ${size}: ${bad ? `${bad} BAD` : 'ALL GOOD'}`); process.exit(bad ? 1 : 0)
