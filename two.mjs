// A laptop sleeps for minutes with the chat open while the person goes on elsewhere: whose words are there in the end?
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', A_URL = 'http://127.0.0.1:27633/', B_URL = 'http://127.0.0.1:27634/', OUT = process.argv[2], ROUNDS = Number(process.argv[3] ?? 12)
mkdirSync(OUT, { recursive: true }); writeFileSync(`${OUT}/plan.txt`, 'A picture for the made-up plan.\n')
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
// B's page comes through this one, so that its connection to the engine can be cut, and only that: a dev
// server that goes away as well would have the page load itself again.
const lines = new Set(); let cut = false
net.createServer((from) => {
  from.on('error', () => {})
  from.once('data', (first) => {
    const engine = /^GET \/ws/.test(first.toString('latin1')); if (engine && cut) return from.destroy()
    const to = net.connect(27633, '127.0.0.1'); if (engine) lines.add(from)
    to.write(first); from.pipe(to).pipe(from)
    to.on('error', () => {}); for (const end of [from, to]) end.on('close', () => { from.destroy(); to.destroy(); lines.delete(from) })
  })
}).listen(27634, '127.0.0.1')
const breakOff = () => { cut = true; console.log(`       (cut: ${lines.size})`); for (const line of lines) line.destroy() }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let seed = 7; const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const failed = []
const say = (ok, what, more = '') => { if (!ok) failed.push(`${what} ${more}`); console.log(ok ? 'ok    ' : 'FAILED', what, ok ? '' : more) }
// Goes wrong without the repair just the same (run 52941055615): printed, and not counted as a fault of this version.
const old = async (what, ask, ms = 8000) => { const end = Date.now() + ms; let last; do { last = await ask(); if (last === true) return console.log('ok    ', what); await sleep(250) } while (Date.now() < end); console.log('OLD GAP', what, JSON.stringify(last)) }
const chat = (title) => { const { session_id } = call('session::create', { title, kind: 'user', metadata: { cwd: '/work/garden', working_dir: '/work/garden' } }); call('harness::send', { session_id, message: 'Which plants need water?', model: 'gpt-5.2', provider: 'openai' }); return session_id }
const stored = (session_id) => { const got = call('session::get', { session_id }), meta = got.meta ?? got.session ?? got; return { text: meta.draft ?? '', files: (meta.draft_attachments ?? []).length } }
const until = async (what, ask, ms = 15000) => { const end = Date.now() + ms; let last; do { last = await ask(); if (last === true) return say(true, what); await sleep(250) } while (Date.now() < end); say(false, what, JSON.stringify(last)) }
const browser = await chromium.launch()
const open = async (url, kind) => { const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); await context.addInitScript((k) => localStorage.setItem('iii-composer', k), kind); const page = await context.newPage(); page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`)); await page.goto(url, { timeout: 180000, waitUntil: 'domcontentloaded' }); await page.getByLabel('message composer').waitFor({ timeout: 120000 }); return page }
const show = async (page, title) => { await page.getByRole('button', { name: new RegExp(`^open (draft )?${title}`) }).first().click({ timeout: 60000 }); await page.getByRole('heading', { name: title }).first().waitFor({ timeout: 20000 }); await sleep(400) }
const box = (page) => page.getByLabel('message composer').innerText().then((t) => t.replaceAll('\u200b', '').trim())
const type = async (page, text) => { await page.getByLabel('message composer').click(); await page.keyboard.press('End'); await page.keyboard.type(text, { delay: 25 }) }
const clear = async (page) => { await page.getByLabel('message composer').click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace') }
const send = (page) => page.getByRole('button', { name: /^send message/i }).click({ timeout: 15000 })
const is = (page, text) => async () => { const now = await box(page); return now === text || now }
const holds = (id, text) => async () => { const now = stored(id); return (now.text.trim() === text && (text !== '' || now.files === 0)) || now }
const again = async (page, url, title) => { await page.goto(url, { waitUntil: 'domcontentloaded' }); await page.reload({ waitUntil: 'domcontentloaded' }); await show(page, title) }
const picture = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` })
let a, b
try {
  const KIND = process.env.KIND, MINUTES = Number(process.env.MINUTES ?? 3)
  const T = Object.fromEntries(Array.from({ length: ROUNDS }, (_, n) => [`r${n}`, `Tend the border ${n + 1}`])); T.other = 'Move the bench'
  const id = Object.fromEntries(Object.entries(T).map(([k, t]) => [k, chat(t)]))
  const state = (one) => { const got = call('session::get', { session_id: one }); return (got.meta ?? got.session ?? got).status }
  for (const [k, one] of Object.entries(id)) await until(`the made-up model answered in "${T[k]}"`, () => { const now = state(one); return now === 'done' || now === 'idle' || now }, 60000)
  if (failed.length) throw new Error('no chat to try with')
  a = await open(A_URL, process.env.BOX_A); b = await open(B_URL, process.env.BOX_B)
  const life = await b.context().newCDPSession(b)
  const looks = (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const has = (page, words) => async () => { const now = await box(page); return now.includes(words) || now }
  const sent = (one) => JSON.stringify(call('session::messages', { session_id: one, limit: 50 }))
  for (let n = 0; n < ROUNDS; n += 1) {
    const k = `r${n}`; console.log(`\nround ${n + 1}: ${KIND}, ${MINUTES} minutes asleep`)
    await show(a, T[k]); await show(b, T[k])
    await type(a, 'Plant the tulips'); await until('the session has the words', holds(id[k], 'Plant the tulips'))
    await looks(b); await until('the laptop shows them', is(b, 'Plant the tulips'))
    if (KIND === 'own') { await type(b, ', and buy a hose'); await until('the laptop saved its own words', holds(id[k], 'Plant the tulips, and buy a hose')); await looks(a); await until('A shows them', is(a, 'Plant the tulips, and buy a hose')) }
    breakOff(); await life.send('Page.setWebLifecycleState', { state: 'frozen' }); console.log('       the laptop sleeps')
    await clear(a); await type(a, 'Plant roses instead'); await sleep(2000)
    if (KIND === 'own') await type(a, ', and buy a hose')
    await send(a); await until('sent: A is empty', is(a, '')); await sleep(5000)
    // The laptop wakes to an empty session: nobody can tell what became of its text. Only then something new is written.
    await until('the session is empty', holds(id[k], '')); await sleep(MINUTES * 60000)
    await life.send('Page.setWebLifecycleState', { state: 'active' }); cut = false; console.log('       the laptop wakes')
    await sleep(12000)
    console.log(`       awake, it shows ${JSON.stringify(await box(b))}`)
    await type(a, 'Water them'); await until('the session has the new words', holds(id[k], 'Water them'))
    if (KIND === 'again') { breakOff(); await sleep(4000); cut = false; await sleep(9000) }
    await b.evaluate(() => window.dispatchEvent(new Event('blur'))); await sleep(1500)
    await show(b, T.other); await sleep(1500); await show(b, T[k]); await sleep(3000)
    await type(a, ' every day'); await sleep(6000)
    await looks(b); await sleep(4000); await looks(a); await sleep(4000)
    const now = { a: await box(a), b: await box(b), session: stored(id[k]) }; console.log('       ', JSON.stringify(now))
    say(now.a === 'Water them every day', `A still has its newest words, and only those`, JSON.stringify(now))
    say(now.session.text.trim() === 'Water them every day', 'so has the session', JSON.stringify(now))
    say(!now.b.includes('tulips') || KIND === 'own', 'the laptop shows no old draft over them', JSON.stringify(now))
    if (KIND === 'own') say([now.a, now.b, now.session.text, sent(id[k])].some((one) => one.includes('buy a hose')), 'the words typed on the laptop are somewhere', JSON.stringify(now))
    say((sent(id[k]).match(/Plant roses instead/g) ?? []).length >= 1, 'it was sent')
    await picture(a, `a-${n + 1}`); await picture(b, `laptop-${n + 1}`)
  }
} catch (e) { failed.push(String(e.message).slice(0, 500)); for (const [name, page] of [['a', a], ['b', b]]) if (page) await picture(page, `stopped-here-${name}`).catch(() => {}) }
console.log(failed.length ? `\nFAILED (${failed.length}):\n${failed.join('\n')}` : '\nall as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
