// A long chat goes quiet with "Before the cache expires": the summary is written from the cache, the chat stays whole, and who returns doesn't wait.
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'
const [log, shots] = process.argv.slice(2)
mkdirSync(shots, { recursive: true })
const iii = registerWorker('ws://127.0.0.1:49720', { workerName: 'try' })
const call = (function_id, payload = {}) => iii.call({ function_id, payload, timeoutMs: 60_000 })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const asked = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind !== 'title')
const summaries = () => asked().filter((r) => r.kind === 'summary')
let bad = 0
const check = (what, ok, seen) => { if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${what}${ok ? '' : `: ${JSON.stringify(seen)}`}`) }
const id = `quiet-${Date.now().toString(36)}`, LONG = 'The warehouse move has many parts. '.repeat(850)
const idle = async () => { for (let i = 0; i < 300; i++) { const s = await call('harness::status', { session_id: id, verbose: true }); if (['completed', 'failed'].includes(s.status)) return s; await wait(50) } throw new Error('the turn did not end') }
const records = async () => (await call('session::messages', { session_id: id, include_custom: true, limit: 500 })).messages.filter((e) => e.custom?.custom_type === 'compaction').map((e) => e.custom.data)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1920, height: 900 }, colorScheme: 'dark' })
page.setDefaultTimeout(20_000)
await page.clock.install({ time: Date.now() })
const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/${name}.png` }) }
try {
  await page.goto('http://127.0.0.1:49723/#/configuration', { timeout: 90_000 })
  const row = page.locator('#settings-general-autocompact')
  await row.scrollIntoViewIfNeeded()
  await row.getByRole('button').first().click()
  await page.getByRole('combobox', { name: 'Compact idle chats' }).click()
  await page.getByRole('option', { name: 'Before the cache expires' }).click()
  await page.getByText('while the chat is still cached').waitFor()
  await shot('1-setting')
  for (let i = 0; i < 30 && (await call('harness::chat-settings::get')).compaction.idle !== 'before_cache_expires'; i++) await wait(100)
  const { compaction } = await call('harness::chat-settings::get')
  check('one choice sets it, the other setting stays off', compaction.idle === 'before_cache_expires' && compaction.background === false, compaction)

  let context
  for (let n = 1; n <= 40; n++) {
    await call('harness::send', { session_id: id, model: 'claude-opus-5-5', provider: 'anthropic', idempotency_key: `${id}-${n}`, message: `Part ${n} of the plan. ${LONG}`, options: { functions: { allow: ['state::get'] } } })
    await wait(150)
    context = (await idle()).context
    if (context.total + (context.usage?.output ?? 0) > 205_000) break
  }
  const before = asked().length, ends = context.cache_expires_at_ms
  check('the chat is long and its cache has an end', ends > Date.now() && context.total > 200_000, context)
  check('nothing is written right away', summaries().length === 0, summaries())
  // The provider's cache lasts five minutes, the summary is due two before its end: three real minutes.
  for (let i = 0; i < 230 && summaries().length === 0; i++) await wait(1_000)
  await wait(4_000)
  const [summary] = summaries()
  check('one summary, inside the chat, while it was cached', summaries().length === 1 && summary?.inside && summary.at < ends && summary.at > ends - 125_000, { summaries: summaries(), ends })
  check('nearly all of it read from the cache', summary?.read > 0.95 * summary?.tokens, summary)
  check('the chat stayed whole', (await records()).length === 0, await records())
  console.log(`      ${summary?.read} of ${summary?.tokens} tokens from the cache, ${Math.round((ends - summary?.at) / 1000)} s before its end`)

  await page.goto('http://127.0.0.1:49723/', { timeout: 90_000 })
  const composer = page.getByLabel('message composer')
  await composer.first().waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: /^open /i }).first().click()
  await page.locator('[data-message-role="assistant"]').first().waitFor()
  const chip = page.locator('[data-compact-before-send]:visible')
  await page.waitForTimeout(1_000)
  check('no chip after a short pause', (await chip.count()) === 0)
  await page.clock.fastForward(61 * 60_000)
  await chip.waitFor()
  check('an hour later the chip is there', (await chip.innerText()).startsWith('Compact'), await chip.innerText())
  await shot('2-returned')
  await composer.first().click(); await composer.first().fill('Who tells the drivers?'); await page.keyboard.press('Enter')
  const from = Date.now()
  await page.locator('[data-message-role="assistant"]', { hasText: 'Answer to: Who tells the drivers?' }).waitFor()
  const ms = Date.now() - from, kept = await records()
  await shot('3-answered')
  check('it compacts with the summary that was there, without a new one', kept.length === 1 && kept[0].trigger === 'return' && summaries().length === 1, { kept: kept.map(({ trigger }) => trigger), summaries: summaries().length })
  check('and the message runs on it', asked().slice(before).at(-1)?.summarised === true, asked().at(-1))
  console.log(`      answered in ${ms} ms; ${kept[0]?.context_before} -> ${kept[0]?.context_after} tokens`)
} catch (error) { bad++; console.log(`FAIL  ${error.message.split('\n')[0]}`); await shot('9-stopped-here') }
await browser.close()
process.exit(bad ? 1 : 0)
