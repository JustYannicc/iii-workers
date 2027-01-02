// "When they're done" on a running iii: real engine, Compose, ade and harness; only the model is made up.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27631/', [OUT, FILE] = process.argv.slice(2), W = 'provider-anthropic', WD = 'ade::compose::when-done::'
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), T0 = Date.now(), at = () => ((Date.now() - T0) / 1000).toFixed(1).padStart(6)
const call = (f, d = {}) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }) || 'null')
const fails = (f, d) => { try { call(f, d); return '' } catch (e) { return `${e.stdout ?? ''}${e.stderr ?? ''}${e.message}` } }
const failed = []
const check = (what, ok, more = '') => { console.log(at(), ok ? 'ok    ' : 'FAILED', what, ok ? '' : `<< ${typeof more === 'string' ? more : JSON.stringify(more)}`.slice(0, 900)); if (!ok) failed.push(what); return ok }
const until = async (look, s = 60, every = 400) => { const end = Date.now() + s * 1000; for (;;) { let x; try { x = look() } catch { x = null } if (x || Date.now() > end) return x; await sleep(every) } }
const box = (name = W) => call('compose::status', { file: FILE }).containers.find((c) => c.container === name)
const ready = async (name = W, not) => (await until(() => { const c = box(name); return c?.state === 'ready' && c.pid && c.pid !== not && c }, 90))?.pid
const waits = () => call(`${WD}get`).current
let n = 0
const say = (text, session_id) => call('harness::send', { message: text, model: 'claude-opus-5-6', provider: 'anthropic', idempotency_key: `k${++n}-${T0}`, ...(session_id ? { session_id } : {}) }).session_id
const turn = (s) => call('harness::status', { session_id: s }).status
const working = async (text) => { const s = say(text); await until(() => turn(s) === 'running', 20); await sleep(2500); return s }
const over = (s, sec = 90) => until(() => ['completed', 'failed', 'cancelled'].includes(turn(s)) && turn(s), sec)
const answers = (s) => call('session::messages', { session_id: s, limit: 100 }).messages.filter((m) => m.message?.role === 'assistant').map((m) => JSON.stringify(m.message.content))
const whole = (s, words) => answers(s).some((a) => a.includes(`word${words} `) && a.includes('THE-END'))
const RESTART = { operation: 'restart', workers: [W] }
/** Until the chat is over the worker may not change; then it has to, within `s` seconds. */
const restartsAfter = async (what, chats, pid, s = 40) => {
  let early = false
  while (chats.some((c) => turn(c) === 'running')) { if (box()?.pid !== pid) early = true; await sleep(500) }
  const done = Date.now()
  check(`${what}: nothing restarted while a chat was working`, !early)
  const next = await ready(W, pid)
  check(`${what}: then it restarted by itself`, next && Date.now() - done < s * 1000, { pid, next, now: waits() })
  console.log(at(), `       ${((Date.now() - done) / 1000).toFixed(1)} s after the last answer, process ${pid} -> ${next}`)
  check(`${what}: nothing waits any more`, await until(() => waits() === null, 30), waits() ?? '')
  return next
}
const part = async (name, f) => { console.log(`\n${at()} == ${name}`); try { await f() } catch (e) { check(`${name}: the script`, false, `${e.stack} ${e.stderr ?? ''}`) } if (waits()) { try { call(`${WD}cancel`) } catch { /* running */ } } await until(() => !waits(), 30) }

process.on('unhandledRejection', (e) => check('the script', false, String(e?.stack ?? e)))
let pid = await ready()
check('the stack is up', pid && (await ready('ade')) && (await ready('harness')))
// llm-router takes the made-up model's address from `config_override` in stack.yaml.
check('the made-up model is there', await until(() => JSON.stringify(call('router::models::list')).includes('claude-opus-5-6'), 60), 'no model')
const first = say('SLOW 2'); if (!check('a chat answers', (await over(first)) === 'completed' && whole(first, 4), [call('harness::status', { session_id: first }), answers(first)])) { console.log('without a chat that answers nothing else can be tried'); process.exit(1) }

await part('the page: press it, close the page', async () => {
  const chat = await working('SLOW 50 please')
  const browser = await chromium.launch()
  const open = async (width, height, theme) => { const p = await (await browser.newContext({ viewport: { width, height }, colorScheme: theme })).newPage(); await p.goto(`${U}#/workers`, { waitUntil: 'domcontentloaded' }); return p }
  const page = await open(1280, 800, 'light')
  await page.locator('button').filter({ has: page.locator('span', { hasText: new RegExp(`^${W}$`) }) }).first().click({ timeout: 60000 })
  await page.getByRole('button', { name: 'Restart', exact: true }).click({ timeout: 20000 })
  const question = page.getByRole('alertdialog'); await question.waitFor({ timeout: 15000 })
  const text = await question.innerText(); check('the question names the chat', /may end with an error/.test(text), text)
  await page.screenshot({ path: `${OUT}/question.png` })
  await question.getByRole('button', { name: "When they're done" }).click()
  const line = (p) => p.getByText(`Restarts ${W} when 1 chat is done.`)
  await line(page).waitFor({ timeout: 15000 }); await page.screenshot({ path: `${OUT}/waits.png` })
  // A phone opens with the chat in front; Workers is the panel beside it (the dots at the top).
  const other = await open(412, 915, 'dark'), seen = async () => { for (let i = 0; i < 20; i++) { if (await line(other).isVisible().catch(() => false)) return true; await other.getByRole('button', { name: 'show panel 2', exact: true }).click({ timeout: 2000 }).catch(() => {}); await sleep(600) } return false }
  check('a phone shows the same line, one panel further', await seen(), await other.locator('header').first().innerText().catch(() => ''))
  for (const name of ['Restart now', 'Cancel']) check(`a phone has "${name}" beside it`, await other.getByRole('button', { name, exact: true }).isVisible().catch(() => false))
  await other.screenshot({ path: `${OUT}/other-device.png` }); await browser.close()
  check('the chat was still working when the page closed', turn(chat) === 'running', turn(chat))
  pid = await restartsAfter('the page', [chat], pid)
  check('the chat has its whole answer', turn(chat) === 'completed' && whole(chat, 100), [turn(chat), answers(chat)])
})
await part('Cancel', async () => {
  const chat = await working('SLOW 15'); const w = call(`${WD}start`, RESTART)
  const second = fails(`${WD}start`, { operation: 'stop', workers: [W] }); check('a second request is refused and names the first', second.includes(`restart ${W}`), second)
  check('what waits counts the chat', await until(() => waits()?.counts?.chats === 1, 10), waits())
  call(`${WD}cancel`, { id: w.id }); await over(chat); await sleep(9000)
  check('nothing restarted', box().pid === pid && whole(chat, 30), box())
})
await part('two chats, one of them with a second message', async () => {
  const a = await working('SLOW 12'), b = await working('SLOW 25'); call(`${WD}start`, RESTART); say('SLOW 14 and then this', a)
  const all = [a, b]
  pid = await restartsAfter('two chats', all, pid)
  check('both have everything', whole(a, 24) && whole(a, 28) && whole(b, 50), all.map(answers))
})
await part('Restart now', async () => {
  const chat = await working('SLOW 60'); const w = call(`${WD}start`, RESTART); await sleep(1500); const t = Date.now(); call(`${WD}now`, { id: w.id })
  const next = await ready(W, pid); check('it restarted while the chat was working', next && Date.now() - t < 30000, box()); pid = next
  console.log(at(), '       the chat ended as', await over(chat, 120), whole(chat, 120) ? 'with its whole answer' : 'without its whole answer')
})
await part('the compose file changes while it waits', async () => {
  const chat = await working('SLOW 15'); call(`${WD}start`, RESTART); appendFileSync(FILE, '# somebody wrote this\n'); await over(chat)
  const s = await until(() => waits()?.phase === 'failed' && waits(), 40); check('it does not run, and says why', s?.error?.includes('compose file changed') && box().pid === pid, s ?? waits() ?? '')
  call(`${WD}cancel`, { id: s?.id }); check('the line can be dismissed', waits() === null)
})
await part('a real update', async () => {
  const pinned = () => readFileSync(FILE, 'utf8').match(/provider-anthropic:[\s\S]*?version: *"?([\d.]+)/)?.[1]
  const chat = await working('SLOW 20'); check('before: 1.4.6', pinned() === '1.4.6', pinned())
  call(`${WD}start`, { operation: 'set-versions', workers: [W], versions: { [W]: { package: W, version: '1.4.7' } } }); await sleep(4000)
  check('nothing is installed while it waits', pinned() === '1.4.6', pinned())
  pid = await restartsAfter('the update', [chat], pid, 120)
  check('the file has exactly the version that was shown', pinned() === '1.4.7', pinned()); check('the chat has its whole answer', whole(chat, 40), answers(chat))
  const again = say('SLOW 2'); check('a chat answers with the new version', (await over(again)) === 'completed' && whole(again, 4), answers(again))
})
await part('ade restarts while it waits', async () => {
  const old = await ready('ade'), chat = await working('SLOW 30'); call(`${WD}start`, RESTART); call('compose::restart', { file: FILE, container: 'ade' }); await ready('ade', old)
  check('the request is forgotten', await until(() => { const g = call(`${WD}get`); return g.current === null }, 30)); await over(chat); await sleep(9000)
  check('nothing restarted late', box().pid === pid && whole(chat, 60), box())
})
console.log(`\n${failed.length ? `${failed.length} FAILED:\n${failed.join('\n')}` : 'ALL OK'}`); process.exit(failed.length ? 1 : 0)
