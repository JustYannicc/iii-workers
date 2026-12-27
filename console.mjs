// The summary written in the background, in a running console: the switch, and a chat that passes its limit without a wait.
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'
const [log, shots] = process.argv.slice(2)
mkdirSync(shots, { recursive: true })
const iii = registerWorker('ws://127.0.0.1:49720', { workerName: 'try' })
const call = (function_id, payload = {}) => iii.call({ function_id, payload, timeoutMs: 60_000 })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const asked = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind !== 'title')
const summaries = () => asked().filter((r) => r.kind === 'summary').length
let bad = 0
const check = (what, ok, seen) => { if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${what}${ok ? '' : `: ${JSON.stringify(seen)}`}`) }
const LIMIT = 60_000, words = (tokens) => 'The warehouse move has many parts. '.repeat(Math.max(1, Math.round((tokens * 4) / 35)))
const status = (id) => call('harness::status', { session_id: id, verbose: true })
const idle = async (id) => { for (let i = 0; i < 300; i++) { const s = await status(id); if (['completed', 'failed'].includes(s.status)) return s; await wait(100) } throw new Error('the turn did not end') }
const records = async (id) => (await call('session::messages', { session_id: id, include_custom: true, limit: 500 })).messages.filter((e) => e.custom?.custom_type === 'compaction').map((e) => e.custom.data)
const size = async (id) => { const { context } = await idle(id); return context.total + (context.usage?.output ?? 0) }
/** Long messages until the chat's context holds at least `size` tokens. */
const fill = async (id, least) => {
  for (let n = 1; n <= 12; n++) {
    await call('harness::send', { session_id: id, model: 'claude-opus-5-5', provider: 'anthropic', idempotency_key: `${id}-${n}`, message: `Part ${n} of the ${id.split('-')[0]} plan. ${words(7_400)}`, options: { functions: { allow: ['state::get'] } } })
    await wait(300)
    if ((await size(id)) >= least) return
  }
  throw new Error('the chat did not fill')
}
check('the setting is there, off by default', (await call('harness::chat-settings::get')).compaction?.background === false)
await call('harness::chat-settings::set', { patch: { autocompact: { mode: 'tokens', tokens: LIMIT } } })

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
page.setDefaultTimeout(20_000)
const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/${name}.png` }) }
const composer = page.getByLabel('message composer')
const open = async (id) => {
  await page.goto('http://127.0.0.1:49723/', { timeout: 90_000 })
  await composer.first().waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: new RegExp(`^open Warehouse ${id.split('-')[0]}`, 'i') }).first().click()
  await page.locator('[data-message-role="assistant"]').first().waitFor()
}
/** Send as a person and measure how long the answer takes, and whether the page says it compacts meanwhile. */
const send = async (text, long = '') => {
  await composer.first().click(); await composer.first().fill(`${text} ${long}`); await page.keyboard.press('Enter')
  const from = Date.now(), answer = page.locator('[data-message-role="assistant"]', { hasText: `Answer to: ${text}` })
  let said = false
  while (!(await answer.count())) {
    said ||= (await page.getByText(/compacting/i).filter({ visible: true }).count()) > 0
    if (Date.now() - from > 30_000) throw new Error(`no answer to ${text}`)
    await wait(50)
  }
  return { ms: Date.now() - from, said }
}
try {
  /** A chat at 90 % of its limit, open in the page. */
  const nearly = async (id) => {
    await fill(id, 0.6 * LIMIT)
    await open(id)
    await send('Is the plan complete?')
    return send('Who counts the boxes?', words(0.9 * LIMIT - (await size(id))))
  }
  const past = async (id) => send('Who tells the drivers?', words(1.04 * LIMIT - (await size(id))))
  // Off: the end of the turn past the limit compacts while the person waits.
  const off = `off-${Date.now().toString(36)}`
  await nearly(off)
  await wait(500)
  check('off: nothing is written ahead', summaries() === 0, summaries())
  const waited = [await past(off), await send('And the night shift?')]
  await idle(off)
  const slow = Math.max(...waited.map((w) => w.ms))
  // The page's own time misses the part that passes while the next message is typed: the model's log has it all.
  const [summary, next] = asked().slice(asked().findIndex((r) => r.kind === 'summary'))
  check('off: the page says it compacts, and the next message goes out only once the four-second summary is there', waited.some((w) => w.said) && next?.summarised && next.at - summary.at >= 4_000 && (await records(off)).length === 1, { waited, summary, next })
  await shot('1-off-waited')

  await page.goto('http://127.0.0.1:49723/#/configuration', { timeout: 90_000 })
  const row = page.locator('#settings-general-autocompact')
  await row.scrollIntoViewIfNeeded()
  await row.getByRole('button').first().click()
  const toggle = page.getByRole('switch', { name: 'Write the summary in the background' })
  await toggle.waitFor()
  await toggle.click()
  await shot('2-setting')
  for (let i = 0; i < 30 && !(await call('harness::chat-settings::get')).compaction.background; i++) await wait(100)
  const settings = await call('harness::chat-settings::get')
  check('one click turns it on, the other one stays', settings.compaction.background === true && settings.compaction.idle === 'on_return', settings.compaction)

  const on = `on-${Date.now().toString(36)}`, before = summaries()
  await nearly(on)
  await wait(300)
  check('on: one summary is being written after the answer', summaries() === before + 1, summaries() - before)
  const beside = await send('Who books the vans?')
  check('a message beside it is answered at once', beside.ms < 3_000 && !beside.said && (await records(on)).length === 0, beside)
  await wait(4_500)
  const answers = [await past(on), await send('And the night shift?')]
  await idle(on)
  await shot('3-on')
  const fast = Math.max(...answers.map((a) => a.ms))
  check('past the limit nobody waits', fast < 3_000 && !answers.some((a) => a.said), answers)
  const kept = await records(on)
  check('the summary went in, and none was written twice', kept.length === 1 && summaries() === before + 1, { kept, asked: summaries() - before })
  console.log(`      longest answer: off ${slow} ms, on ${fast} ms; ${kept[0]?.context_before} -> ${kept[0]?.context_after} tokens, trigger ${kept[0]?.trigger}`)
} catch (error) { bad++; console.log(`FAIL  ${error.message.split('\n')[0]}`); await shot('9-stopped-here') }
await browser.close()
process.exit(bad ? 1 : 0)
