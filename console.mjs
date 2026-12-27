// Back in a long chat, in a running console: the chip appears when the cache ends, Keep keeps, Compact compacts.
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'
const [log, shots] = process.argv.slice(2)
mkdirSync(shots, { recursive: true })
const iii = registerWorker('ws://127.0.0.1:49720', { workerName: 'try' })
const call = (function_id, payload = {}) => iii.call({ function_id, payload, timeoutMs: 60_000 })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const asked = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind !== 'title')
let bad = 0
const check = (what, ok, seen) => { if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${what}${ok ? '' : `: ${JSON.stringify(seen)}`}`) }
const id = `long-${Date.now().toString(36)}`
const idle = async () => { for (let i = 0; i < 300; i++) { const s = await call('harness::status', { session_id: id, verbose: true }); if (['completed', 'failed'].includes(s.status)) return s; await wait(100) } throw new Error('the turn did not end') }
const provider = (await call('router::provider::list')).providers.find((p) => p.id === 'anthropic')
check('the router lists the cache time the provider declared', provider?.prompt_cache_ttl_ms === 300_000, provider)
check('the setting is there, on by default', (await call('harness::chat-settings::get')).compaction?.idle === 'on_return')
for (const [n, word] of ['first', 'second', 'third'].entries()) {
  await call('harness::send', { session_id: id, model: 'claude-opus-5-5', provider: 'anthropic', idempotency_key: `${id}-${n}`, message: `The ${word} question. ${'The warehouse move has many parts. '.repeat(60)}`, options: { functions: { allow: ['state::get'] } } })
  await wait(300)
  await idle()
}
const { context } = await idle()
check('the chat holds 216k tokens', context.total + (context.usage?.output ?? 0) === 216_000, context)
check('its cache ends five minutes after the request', Math.abs(context.cache_expires_at_ms - context.timestamp - 300_000) < 5, context)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' })
page.setDefaultTimeout(20_000)
await page.clock.install({ time: Date.now() })
const shot = async (name) => { await page.waitForTimeout(500); await page.screenshot({ path: `${shots}/${name}.png` }) }
/** Buttons of the box's row that lie on each other. */
const overlaps = () => page.evaluate(() => {
  const row = [...document.querySelectorAll('.composer-desktop-toolbar')].find((e) => e.offsetParent)
  const all = [...(row?.querySelectorAll('button') ?? [])].map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent, r: b.getBoundingClientRect() })).filter((b) => b.r.width > 0)
  const hits = []
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) {
    const inside = (x, y) => x.left <= y.left && x.right >= y.right
    if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && !inside(a.r, b.r) && !inside(b.r, a.r)) hits.push([a.name, b.name])
  }
  return { width: Math.round(row?.clientWidth ?? 0), hits }
})
try {
  await page.goto('http://127.0.0.1:49723/', { timeout: 90_000 })
  const composer = page.getByLabel('message composer')
  await composer.first().waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: /^open /i }).first().click()
  await page.locator('[data-message-role="assistant"]').first().waitFor()
  const chip = page.locator('[data-compact-before-send]:visible')
  await page.waitForTimeout(1_500)
  await shot('1-still-cached')
  check('no chip while the provider has the chat cached', (await chip.count()) === 0)
  for (const width of [1920, 1500, 1280]) { // the same row without the chip, to compare
    await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(400)
    const seen = await overlaps(); console.log(`      without the chip, window ${width}, row ${seen.width}: ${seen.hits.length} overlaps ${JSON.stringify(seen.hits)}`)
  }
  await page.clock.fastForward(5 * 60_000 + 2_000)
  await page.waitForTimeout(500)
  check('five minutes later the cache is gone, but the pause is short: still none', (await chip.count()) === 0)
  await page.clock.fastForward(56 * 60_000)
  await chip.waitFor()
  await shot('2-compact-narrow')
  for (const width of [1280, 1500, 1920]) {
    await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(500)
    const seen = await overlaps()
    check(`nothing in the row overlaps, window ${width}, row ${seen.width}`, seen.width > 0 && seen.hits.length === 0, seen)
    await shot(`2-compact-${width}`)
  }
  await page.setViewportSize({ width: 1920, height: 800 })
  check('an hour after the last answer it says what the next message would read again', (await chip.innerText()).replace(/\s+/g, ' ') === 'Compact 216k', await chip.innerText())
  await chip.click()
  await page.mouse.move(5, 5)
  await shot('3-keep')
  check('one click: Keep', (await chip.innerText()).startsWith('Keep'), await chip.innerText())
  const send = async (text) => { await composer.first().click(); await composer.first().pressSequentially(text); await page.keyboard.press('Enter'); await page.locator('[data-message-role="assistant"]', { hasText: `Answer to: ${text}` }).waitFor({ timeout: 30_000 }) }
  let before = asked().length
  await send('keep it whole')
  let now = asked().slice(before)
  check('Keep: one request, no summary, the whole chat', now.length === 1 && now[0].kind === 'reply' && now[0].messages >= 7 && !now[0].summarised, now)
  await chip.waitFor() // the browser's clock is past the new cache time too
  check('and it was for that message only', (await chip.innerText()).startsWith('Compact'), await chip.innerText())
  before = asked().length
  await composer.first().click(); await composer.first().pressSequentially('tell the drivers'); await page.keyboard.press('Enter')
  await wait(1_500); await shot('4-compacting')
  await page.locator('[data-message-role="assistant"]', { hasText: 'Answer to: tell the drivers' }).waitFor({ timeout: 40_000 })
  await shot('5-compacted')
  now = asked().slice(before)
  check('Compact: the summary first, then the message on it', now.length === 2 && now[0].kind === 'summary' && now[1].kind === 'reply' && now[1].summarised && now[1].messages < 9, now)
  check('the chat says so', await page.getByText(/Compacted before sending/).first().isVisible().catch(() => false))
  check('and the chip is gone', (await chip.count()) === 0)
  const record = (await call('session::messages', { session_id: id, include_custom: true, limit: 200 })).messages.find((e) => e.custom?.custom_type === 'compaction')?.custom.data
  check('the record says why and how much', record?.trigger === 'return' && record.context_after < record.context_before, record)
  console.log(`      ${record?.context_before} -> ${record?.context_after} tokens`)
} catch (error) { bad++; console.log(`FAIL  ${error.message.split('\n')[0]}`); await shot('9-stopped-here') }
await browser.close()
process.exit(bad ? 1 : 0)
