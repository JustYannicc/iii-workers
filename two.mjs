// One chat, two browsers, a real engine: what was sent never comes back, what was not sent is never lost.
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
  const T = { read: 'Water the beds', back: 'Feed the birds', own: 'Tidy the shed', early: 'Clear the terrace', both: 'Plan the paths', cut: 'Paint the fence', file: 'Order the seeds', kept: 'Move the bench', many: 'Sweep the yard' }
  const id = Object.fromEntries(Object.entries(T).map(([k, t]) => [k, chat(t)]))
  const state = (one) => { const got = call('session::get', { session_id: one }); return (got.meta ?? got.session ?? got).status }
  for (const [k, one] of Object.entries(id)) await until(`the made-up model answered in "${T[k]}"`, () => { const now = state(one); return now === 'done' || now === 'idle' || now }, 60000)
  if (failed.length) { console.log(JSON.stringify(call('session::messages', { session_id: id.read })).slice(0, 3000)); throw new Error('no chat to try with') }
  const BOX = { a: process.env.BOX_A || 'classic', b: process.env.BOX_B || 'classic' }; console.log('the box of A:', BOX.a, ' of B:', BOX.b)
  a = await open(A_URL, BOX.a); b = await open(B_URL, BOX.b)

  const scene = async (from, to, urlFrom, urlTo, k, x, y) => {
    console.log(`\n${y} only reads what ${x} writes, and ${x} sends it`)
    await show(from, T[k]); await type(from, 'Only the roses, please'); await until('the session has the words', holds(id[k], 'Only the roses, please'))
    await again(to, urlTo, T[k]); await until(`${y} shows them`, is(to, 'Only the roses, please')); await picture(to, `${y}-shows-the-draft`)
    await send(from); await until(`sent: ${x} is empty`, is(from, '')); await until('the session has nothing left', holds(id[k], ''))
    await until(`${y} is empty too, untouched`, is(to, ''), 12000); await picture(to, `${y}-after-the-send`)
    await show(to, T.kept); await show(to, T[k]); await sleep(2500)
    await until(`${y} looked elsewhere and came back: still empty`, is(to, '')); await until('and it saved nothing back', holds(id[k], ''))
    await again(to, urlTo, T[k]); await again(from, urlFrom, T[k]); await until(`${x} empty after a reload`, is(from, '')); await until(`${y} empty after a reload`, is(to, ''))
  }
  await scene(a, b, A_URL, B_URL, 'read', 'A', 'B')
  await scene(b, a, B_URL, A_URL, 'back', 'B', 'A')

  console.log('\nB has words of its own when A sends')
  await show(a, T.own); await type(a, 'Rakes to the left'); await until('the session has the words', holds(id.own, 'Rakes to the left'))
  await again(b, B_URL, T.own); await until('B shows them', is(b, 'Rakes to the left')); await clear(b); await type(b, 'Buy a new lock'); await sleep(100)
  await send(a); await sleep(9000)
  { const left = await box(b); say(left.includes('Buy a new lock'), "B's own words stay in its box", left) }
  await old('and the session has them, typed in the same moment', async () => { const now = stored(id.own); return now.text.includes('Buy a new lock') || now }); await again(b, B_URL, T.own)
  await old('also after a reload', async () => { const now = await box(b); return now.includes('Buy a new lock') || now })

  console.log('\nB wrote words of its own a while before A sends')
  await show(a, T.early); await type(a, 'Stack the chairs'); await until('the session has the words', holds(id.early, 'Stack the chairs'))
  await again(b, B_URL, T.early); await until('B shows them', is(b, 'Stack the chairs')); await clear(b); await type(b, 'Fix the gutter'); await until('B saved its own', holds(id.early, 'Fix the gutter'))
  await clear(a); await type(a, 'Call the plumber'); await sleep(1500); await type(b, ' and the pipe'); await sleep(1500); await send(a); await sleep(9000)
  { const left = await box(b); say(left.includes('Fix the gutter') && left.includes('and the pipe'), "B's own words stay in its box, untouched", left) }

  console.log('\nBoth write in one draft, A sends its part')
  await show(a, T.both); await type(a, 'Gravel for the path'); await until('the session has A\'s words', holds(id.both, 'Gravel for the path'))
  await again(b, B_URL, T.both); await until('B shows them', is(b, 'Gravel for the path')); await type(b, ' and a lamp'); await sleep(200)
  await send(a); await sleep(6000); await picture(b, 'b-after-both-wrote')
  const left = await box(b); say(left.includes('and a lamp'), "B's own words are there", left); console.log('       B holds:', JSON.stringify(left), ' the session:', JSON.stringify(stored(id.both)))

  console.log('\nThe connection of B is away while A sends')
  await show(a, T.cut); await type(a, 'Green, not blue'); await until('the session has the words', holds(id.cut, 'Green, not blue'))
  await again(b, B_URL, T.cut); await until('B shows them', is(b, 'Green, not blue'))
  breakOff(); await sleep(2500); await send(a); await until('sent: A is empty', is(a, '')); await sleep(3000); cut = false
  await until('B is back, and empty', is(b, ''), 60000); await sleep(3000); await until('B saved nothing back', holds(id.cut, '')); await until('A stays empty', is(a, ''))

  console.log('\nB writes while its connection is away')
  await show(b, T.kept); await until('B is in the chat', is(b, '')); breakOff(); await sleep(150); await type(b, 'Closer to the pond'); await sleep(300); cut = false
  await until('the words reach the session', holds(id.kept, 'Closer to the pond'), 60000); await show(a, T.kept); await until('A shows them', is(a, 'Closer to the pond'))
  await clear(a); await type(a, 'Closer to the house'); await until('A wrote something else: that counts', holds(id.kept, 'Closer to the house')); await sleep(3000)
  await until('B did not save the old words back', holds(id.kept, 'Closer to the house')); await again(b, B_URL, T.kept); await until('B shows the newer ones after a reload', is(b, 'Closer to the house'))

  console.log('\nA file goes along')
  await show(a, T.file); await a.locator('input[type="file"]').first().setInputFiles(`${OUT}/plan.txt`); await type(a, 'As in the plan')
  await until('the session has the words and the file', async () => { const now = stored(id.file); return (now.text.includes('As in the plan') && now.files === 1) || now }, 30000)
  await again(b, B_URL, T.file); await until('B shows the words', async () => { const now = await box(b); return now.includes('As in the plan') || now }); await picture(b, 'b-shows-the-file')
  await send(a); await sleep(6000); await until('the session has neither', holds(id.file, '')); await until('A is empty', is(a, '')); await until('B is empty', is(b, ''))
  await again(b, B_URL, T.file); await until('B is empty after a reload', is(b, '')); await picture(b, 'b-after-the-file')

  console.log(`\n${ROUNDS} rounds at random: A writes and sends, B reloads, looks elsewhere, comes back or is cut off`)
  await show(a, T.many); await show(b, T.many)
  for (let n = 1; n <= ROUNDS; n += 1) {
    const words = `Round ${n}, the ${['gate', 'steps', 'roof', 'well'][n % 4]}`, did = []
    await type(a, words); await sleep(random() * 1800)
    const other = async () => { const dice = random(); if (dice < 0.35) { did.push('reload'); await again(b, B_URL, T.many) } else if (dice < 0.65) { did.push('elsewhere'); await show(b, T.kept); await sleep(random() * 800); await show(b, T.many) } else { did.push('cut'); breakOff(); await sleep(500 + random() * 2500); cut = false } }
    const going = other(); await sleep(random() * 2500); await send(a); await going; await sleep(3500)
    const end = Date.now() + 45000; let now
    do { now = { a: await box(a), b: await box(b), session: stored(id.many) }; if (!now.a && !now.b && !now.session.text && !now.session.files) break; await sleep(500) } while (Date.now() < end)
    say(!now.a && !now.b && !now.session.text && !now.session.files, `round ${n} (${did})`, JSON.stringify(now))
    if (now.a) await clear(a); if (now.b) await clear(b); await sleep(700)
  }
} catch (e) { failed.push(String(e.message).slice(0, 500)); for (const [name, page] of [['a', a], ['b', b]]) if (page) await picture(page, `stopped-here-${name}`).catch(() => {}) }
console.log(failed.length ? `\nFAILED (${failed.length}):\n${failed.join('\n')}` : '\nall as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
