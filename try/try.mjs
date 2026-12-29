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

await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
await part('open', async () => { await open(); await send('Good morning'); check('a message goes out', await until(async () => times(await chat(), 'Good morning') === 1)); await rests(); await sleep(1000) })

await part('Enter with nothing pending', async () => {
  for (const [ms, fruit] of [[0, 'plums'], [0, 'dates'], [0, 'kiwis'], [60, 'figs'], [400, 'pears']]) {
    await write(`The ${fruit}`); await go(); if (ms) await sleep(ms)
    await reload(); await p.waitForTimeout(4500)
    const [inChat, inBox] = [times(await chat(), `The ${fruit}`), (await words()).includes(`The ${fruit}`)]
    check(`a reload ${ms} ms after Enter: in the chat or in the box, not both`, inChat + (inBox ? 1 : 0) === 1 && (!inBox || once(await words(), `The ${fruit}`)), JSON.stringify([inChat, await words()]))
    console.log(`     it was in the ${inBox ? 'box' : 'chat'}`); if (inBox) await clear(); await rests(); await p.waitForTimeout(600)
  }
})
await part('a file that uploads', async () => {
  for (const [ms, fruit] of [[1200, 'quinces'], [0, 'limes'], [0, 'lemons']]) {
    hold = 'session::put-attachment'; await attach(`${fruit}.pdf`); await write(`The ${fruit}`); await withFile(`${fruit}.pdf`); await go(); if (ms) { await sleep(ms); check('the box is empty meanwhile', (await words()) === '', await words()) }
    await reload()
    check(`a reload ${ms} ms after it was sent: the words are back, once`, await until(async () => once(await words(), `The ${fruit}`), 9000), await words())
    const named = (await p.locator('body').innerText()).includes(`Attach again: ${fruit}.pdf`), there = once(await words(), `${fruit}.pdf`)
    check(ms ? 'with the file' : 'with the file, or the chat names it', there || (!ms && named), await words()); if (!ms) console.log(`     the file was ${there ? 'there' : 'named'}`); check('and it is not in the chat', times(await chat(), `The ${fruit}`) === 0)
    if (ms) { await shot('back'); await reload(); check('a second reload changes nothing', once(await words(), `The ${fruit}`) && once(await words(), `${fruit}.pdf`), await words()); await go(); check('sent now, it is there once', await until(async () => times(await chat(), `The ${fruit}`) === 1), JSON.stringify(await chat())); await rests() }
    else { await clear(); await p.waitForTimeout(1200) }
  }
})
await part('while the agent works', async () => {
  await send('a slow story'); await until(works); hold = 'session::put-attachment'; await attach('map.pdf'); await write('The cherries'); await go(); await sleep(900); await reload()
  check('it is back too', await until(async () => once(await words(), 'The cherries'), 9000), await words()); check('and not in the queue', times(await queue(), 'cherries') === 0); await clear(); await p.waitForTimeout(1000); await rests()
})
await part('its answer never comes', async () => {
  answers = '"harness::send"'; await write('The apples'); await go(); await until(async () => times(await chat(), 'The apples') === 1); await reload(); await p.waitForTimeout(4500)
  check('it is not offered again', (await words()) === '' && times(await chat(), 'The apples') === 1, JSON.stringify([await words(), await chat()])); await rests()
})
await part('/compact waits', async () => {
  await send('one slow story more'); await until(works); await send('/compact keep the gate'); await send('The melons')
  check('both wait, in their order', JSON.stringify(await queue()) === JSON.stringify(['/compact keep the gate', 'The melons']), JSON.stringify(await queue())); check('the command has Send now', (await strip.locator('li').first().getByRole('button', { name: /Send now/ }).count()) === 1); await shot('compact')
  await until(async () => times(await chat(), 'The melons') === 1, 60000); const order = (await path()).map((e) => `${e.custom?.custom_type ?? ''} ${JSON.stringify(e.custom?.data ?? e.message?.content ?? '').slice(0, 200)}`), at = (t) => order.findLastIndex((x) => x.includes(t))
  check('it ran before the message was read', at('"compacting"') > at('one slow story more') && at('"compacting"') < at('The melons'), order.slice(-6).join(' / ').slice(0, 600)); await rests()
})
await part('a waiting message is edited', async () => {
  const edit = async (t) => { const row = strip.locator('li', { hasText: t }); if (!phone) await row.hover(); await press(row.getByLabel('Edit', { exact: true })); check('Edit opens it', await until(async () => (await words()) === t, 5000), await words()) }
  const retype = async (t) => { await clear(); await p.keyboard.type(t, { delay: 25 }); await p.waitForTimeout(700); check('the box has what was typed, letter for letter', (await words()) === t, await words()) }
  await send('an epic story'); await until(works); await send('The berries'); await write('My own draft'); await p.waitForTimeout(1200)
  await edit('The berries'); await retype('The ripe berries'); await shot('edit'); await reload()
  check('after a reload it is open, with the changed words', await until(async () => (await words()) === 'The ripe berries', 9000), await words())
  check('its message waits as it was', (await queue()).includes('held(edit) The berries'), JSON.stringify(await queue()))
  await enter(); await go(); check('saved, it goes on at its place', await until(async () => (await queue())[0] === 'The ripe berries' || times(await chat(), 'The ripe berries') === 1, 8000), JSON.stringify(await queue()))
  check('and the draft is back', await until(async () => (await words()) === 'My own draft', 5000), await words())
  await rests(); await clear(); await send('an epic story again'); await until(works); await send('The nuts'); await edit('The nuts'); await retype('The hard nuts'); await reload(); await until(async () => (await words()) === 'The hard nuts', 9000)
  await press(strip.getByRole('button', { name: 'Cancel' })); await p.waitForTimeout(1200); check('Cancel leaves it as it was', (await queue()).concat(await chat()).filter((t) => t === 'The nuts').length === 1, JSON.stringify(await queue()))
  await reload(); await p.waitForTimeout(1500); check('and the next reload opens nothing', (await words()) === '', await words())
  await rests(); const c = await chat(); check('each went out once, as it was saved', times(c, 'The ripe berries') === 1 && !c.includes('The berries') && times(c, 'The nuts') === 1 && times(c, 'The hard nuts') === 0, JSON.stringify(c.slice(-5)))
})
const real = errors.filter((e) => !e.includes('ResizeObserver loop')); check('no page errors', real.length === 0, real.join(' / '))
await browser.close(); console.log(`${name} ${size}: ${bad ? `${bad} BAD` : 'ALL GOOD'}`); process.exit(bad ? 1 : 0)
