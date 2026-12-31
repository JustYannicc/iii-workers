// The first browser sends less than a second before the second one's connection goes: does the text go there, too?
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
  const T = { queue: 'Count the pots', idle: 'Mend the hose' }
  const id = Object.fromEntries(Object.entries(T).map(([k, t]) => [k, chat(t)]))
  const state = (one) => { const got = call('session::get', { session_id: one }); return (got.meta ?? got.session ?? got).status }
  const rests = (one) => () => { const now = state(one); return now === 'done' || now === 'idle' || now }
  for (const [k, one] of Object.entries(id)) await until(`the made-up model answered in "${T[k]}"`, rests(one), 60000)
  if (failed.length) throw new Error('no chat to try with')
  const waits = (one) => { try { return (call('harness::status', { session_id: one, verbose: true })?.queued ?? []).length } catch (e) { return String(e.message).slice(0, 120) } }
  const BOX = { a: process.env.BOX_A, b: process.env.BOX_B }; console.log('the box of A:', BOX.a, ' of B:', BOX.b)
  a = await open(A_URL, BOX.a); b = await open(B_URL, BOX.b)
  const enter = async (page) => { await page.getByLabel('message composer').click(); await page.keyboard.press('Enter') }
  const left = {}, seen = {}
  const kinds = [
    ['it waits in the queue, B is back before it goes out', 'queue', true, 2500],
    ['it waits in the queue and goes out while B is away', 'queue', true, 24000],
    ['the agent is free', 'idle', false, 3000],
  ]
  for (const [what, k, isBusy, away] of kinds) {
    console.log(`\n${what}`); left[what] = 0; seen[what] = 0
    await show(a, T[k]); await show(b, T[k])
    for (let n = 1; n <= ROUNDS; n += 1) {
      const words = `Also the lids, number ${n}`
      if (isBusy) { await type(a, `Count them slowly, ${n}`); await enter(a); await until('the agent is busy', () => { const now = state(id[k]); return now === 'working' || now }, 10000); await sleep(1200) }
      await type(a, words); await until('the session has the draft', holds(id[k], words), 20000)
      // Saving a draft tells nobody: B looks when somebody comes back to its window.
      await b.evaluate(() => window.dispatchEvent(new Event('focus'))); await until('B shows the draft', is(b, words), 20000)
      const from = Date.now(); await enter(a); let queued = 0; const gap = 150 + random() * 700
      do { queued = waits(id[k]) } while (isBusy && !queued && Date.now() - from < 900); await sleep(Math.max(0, from + gap - Date.now()))
      const there = await box(b), after = Date.now() - from; breakOff()
      const isSeen = there === words; if (isSeen) seen[what] += 1
      console.log(`       ${after} ms after the send: ${queued} waiting, B shows ${JSON.stringify(there)}`)
      await sleep(1500); console.log(`       a moment later: ${waits(id[k])} waiting, the agent ${state(id[k])}`); await sleep(away - 1500); cut = false; await sleep(9000)
      console.log(`       B 9 s after its connection is back: ${JSON.stringify(await box(b))}`)
      await until('the agent is done', rests(id[k]), 90000); await sleep(12000)
      const now = { a: await box(a), b: await box(b), session: stored(id[k]) }
      if (now.b) { left[what] += 1; console.log(`LEFT   ${n}: B still shows ${JSON.stringify(now.b)}`); await picture(b, `left-${k}-${away}-${n}`) }
      say(!now.a && !now.session.text, `${n}: nothing back at A, nothing in the session`, JSON.stringify(now))
      if (now.b) { await clear(b); await sleep(2500) } if (await box(a)) { await clear(a); await sleep(1500) }
    }
  }
  for (const [what] of kinds) console.log(`RESULT ${what}: B still showed the draft at the cut in ${seen[what]} of ${ROUNDS}, the sent text stayed in B in ${left[what]} of ${ROUNDS}`)
} catch (e) { failed.push(String(e.message).slice(0, 500)); for (const [name, page] of [['a', a], ['b', b]]) if (page) await picture(page, `stopped-here-${name}`).catch(() => {}) }
console.log(failed.length ? `\nFAILED (${failed.length}):\n${failed.join('\n')}` : '\nall as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
