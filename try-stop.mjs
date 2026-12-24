// Stop while a turn prepares, answers and runs a function: how long until the caller has its answer, until
// the turn has ended, and whether anything still happens after that. First through the function a client
// calls, then once each in a real console.
// node try-stop.mjs ENGINE_URL PAGE_URL LABEL PICTURES
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'

const [url, pageUrl, label, pictures] = process.argv.slice(2)
if (!/^ws:\/\/(127\.0\.0\.1|localhost):/.test(url ?? '')) throw new Error('a scratch engine on this machine only')
const HOLD = 6_000
const marker = '/tmp/try-stop-marker'
const folder = '/tmp/try-stop-folder'
mkdirSync(folder, { recursive: true })
const iii = registerWorker(url, { workerName: 'try-stop' })
const call = (function_id, payload) => iii.call({ function_id, payload, timeoutMs: 40_000 })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
setTimeout(() => { console.log('gave up after 8 minutes'); process.exit(1) }, 480_000)

// A hook that takes as long as the slow ones of a busy server together, for chats that ask for it.
const preparing = new Map()
iii.registerFunction('try-stop::slow-start', async ({ session_id }) => {
  const slow = preparing.get(session_id) ?? preparing.get('any')
  if (!slow) return { decision: 'continue' }
  slow()
  await wait(HOLD)
  return { decision: 'continue' }
})
iii.observe({ function_id: 'harness::hook::on-pre-turn', args: { timeout_ms: HOLD + 2_000, on_error: 'fail_open' } }, 'try-stop::slow-start')
await wait(2_000)

// Nobody asks before a function runs: the gate's default would hold every command.
{
  const id = 'default-approval-gate' // compose puts the namespace in front
  let value
  for (let i = 0; i < 60 && !value; i++) value = (await call('configuration::get', { id }).catch(() => wait(1_000)))?.value
  await call('configuration::set', { id, value: { ...value, default_mode: 'full' } })
  const set = (await call('configuration::get', { id })).value?.default_mode
  if (set !== 'full') throw new Error(`the gate still asks first: ${set}`)
  await wait(1_000)
}
const { models } = await call('router::models::list', {})
const model = models.find((m) => m.id === 'gpt-6-luna') ?? models[0]
const stamp = Date.now().toString(36)
let n = 0
const send = (session_id, text) => call('harness::send', {
  session_id, model: model.id, provider: model.provider, idempotency_key: `try-${stamp}-${++n}`,
  message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() },
  session: { metadata: { surface: 'console' } },
  options: { functions: { allow: ['*'] }, metadata: { fs_scope: { root: folder } } },
})
const status = async (session_id) => (await call('harness::status', { session_id }).catch(() => null)) ?? {}
const entries = async (session_id) => (await call('session::messages', { session_id }).catch(() => null))?.messages ?? []
const until = async (what, ms = 30_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await what()) return true; await wait(40) } return false }
const replies = async (id) => (await entries(id)).filter((e) => e.message?.role === 'assistant')
const said = async (id) => JSON.stringify((await replies(id)).map((e) => e.message.content))
const ENDED = ['completed', 'failed', 'cancelled']
// Through `sh`: shell::exec itself knows no `&&`.
const TOOL = `call shell::exec {"command":"sh","args":["-c","sleep 12 && touch ${marker}"]}`
const PHASES = {
  preparing: { text: 'Tell me which trees grow well next to the garden gate, slow please', ready: null },
  answering: { text: 'Tell me which trees grow well next to the garden gate, slow please', ready: async (id) => (await said(id)).length > 60 },
  'running a function': { text: TOOL, ready: async (id) => /shell::exec/.test(await said(id)) && !(await entries(id)).some((e) => e.message?.role === 'function_result') },
}

async function byFunction(phase) {
  const { text, ready } = PHASES[phase]
  const id = `try-${stamp}-${++n}`
  rmSync(marker, { force: true })
  const inHook = new Promise((r) => { if (!ready) preparing.set(id, r) })
  await send(id, text)
  const reached = ready ? await until(() => ready(id)) : await Promise.race([inHook.then(() => true), wait(15_000).then(() => false)])
  await wait(ready ? 700 : 300)
  const before = await status(id)
  if (phase === 'running a function' && !(await PHASES[phase].ready(id))) console.log(`${label} | the function had ended before the stop: this line proves nothing`)
  const t = Date.now()
  let answer
  try { answer = await call('harness::stop', { session_id: id }) } catch (e) { answer = { error: String(e.message ?? e).slice(0, 90) } }
  const answered = Date.now() - t
  const ended = await until(async () => ENDED.includes((await status(id)).status), 45_000)
  const over = Date.now() - t
  const size = (all) => new Map(all.map((e) => [e.entry_id, JSON.stringify(e.message.content).length]))
  const then = size(await replies(id))
  // Written right away: the next message has to get its answer, and only that one.
  await send(id, 'Pears, once')
  const next = await until(async () => /Pears, once/.test(await said(id)), 30_000)
  await wait(1_500)
  // What the stopped turn still wrote: longer replies, or new ones that don't answer the next message.
  let more = 0
  for (const e of await replies(id)) {
    const length = JSON.stringify(e.message.content).length
    if (then.has(e.entry_id)) more += length - then.get(e.entry_id)
    else if (!/Pears, once/.test(JSON.stringify(e.message.content))) more += length
  }
  console.log(`${label} | ${phase.padEnd(18)} | answered ${String(answered).padStart(6)} ms | ended ${String(ended ? over : -1).padStart(6)} ms as ${(await status(id)).status && ended ? 'told' : '?'} | reached ${reached} (${before.status ?? '-'}) | next message answered ${next} | grew after the stop by ${more} | ${JSON.stringify(answer)}`)
  return id
}

for (let i = 0; i < 3; i++) for (const phase of Object.keys(PHASES)) await byFunction(phase)
await wait(13_000)
console.log(`${label} | the stopped command still wrote its file: ${existsSync(marker)}`)

// The same once in a console, by the button a person presses.
if (pageUrl) {
  mkdirSync(pictures, { recursive: true })
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark' })).newPage()
  page.setDefaultTimeout(30_000)
  await page.goto(pageUrl, { timeout: 60_000 })
  const composer = page.getByLabel('message composer')
  await composer.waitFor()
  const button = page.getByRole('button', { name: /stop generating/i })
  for (const phase of Object.keys(PHASES)) {
    try {
      await page.getByRole('button', { name: /^new chat/i }).first().click()
      await page.locator('[data-message-role="user"]').first().waitFor({ state: 'hidden' })
      const inHook = new Promise((r) => { if (phase === 'preparing') preparing.set('any', r); else preparing.delete('any') })
      await composer.click()
      await composer.pressSequentially(PHASES[phase].text, { delay: 3 })
      // Not Enter: a `::` in the text opens a list of functions, which takes that key.
      await page.getByRole('button', { name: /^send( message)?$/i }).click()
      await button.waitFor()
      if (phase === 'preparing') await Promise.race([inHook, wait(15_000)])
      else if (phase === 'answering') await page.locator('[data-message-role="assistant"]', { hasText: 'This is' }).first().waitFor()
      else await wait(3_000)
      await wait(400)
      const t = Date.now()
      await button.click()
      await button.waitFor({ state: 'hidden', timeout: 45_000 })
      const gone = Date.now() - t
      await page.screenshot({ path: `${pictures}/${label}-${phase.replace(/ /g, '-')}.png` })
      const words = await page.locator('[data-message-role="assistant"]').allInnerTexts()
      await wait(5_000)
      const later = await page.locator('[data-message-role="assistant"]').allInnerTexts()
      console.log(`${label} | console, ${phase} | the button is gone after ${gone} ms | the answer went on: ${later.join().length > words.join().length + 5}`)
    } catch (e) {
      console.log(`${label} | console, ${phase} | FAILED: ${String(e.message).split('\n')[0].slice(0, 160)}`)
      await page.screenshot({ path: `${pictures}/${label}-${phase.replace(/ /g, '-')}-failed.png` }).catch(() => {})
    }
    preparing.delete('any')
  }
  await browser.close()
}
process.exit(0)
