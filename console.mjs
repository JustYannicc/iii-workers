// Codex without its adapter in a running console: a question, a sub-agent and the slash commands, by hand.
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'
const [root, shots, logs] = process.argv.slice(2)
mkdirSync(shots, { recursive: true })
const iii = registerWorker('ws://127.0.0.1:49720', { workerName: 'try' })
const call = (function_id, payload = {}) => iii.call({ function_id, payload, timeoutMs: 60_000 })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = 0
const check = (what, ok, seen) => { if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${what}${ok ? '' : `: ${JSON.stringify(seen)?.slice(0, 1500)}`}`) }
const models = await call('harness::harnesses::models', { harness: 'acp-codex' })
const model = (models.models ?? models.rows ?? models)[0]
console.log('model', JSON.stringify(model).slice(0, 200))
const metadata = { fs_scope: { root } }
const send = (id, title, message) => call('harness::send', { session_id: id, harness: 'acp-codex', model: model.id, provider: model.provider, idempotency_key: `${id}-1`, message, session: { title, metadata }, options: { metadata } })
const said = async (id) => (await call('session::messages', { session_id: id, include_custom: true, limit: 200 })).messages
const ended = async (id) => { for (let i = 0; i < 400; i++) { const s = await call('harness::status', { session_id: id }); if (['completed', 'failed'].includes(s.status)) return s; await wait(100) } return { status: 'still running' } }

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark', deviceScaleFactor: 2 })
page.setDefaultTimeout(15_000)
const shot = async (name) => { await page.waitForTimeout(700); await page.screenshot({ path: `${shots}/${name}.png` }) }
const part = async (name, run) => { try { await run() } catch (error) { bad++; console.log(`FAIL  ${name}: ${error.message.split('\n').slice(0, 14).join(' / ')}`); await shot(`stopped-${name}`); writeFileSync(`${logs}/${name}.txt`, await page.locator('body').ariaSnapshot().catch(() => '')) } }
const open = (title) => page.getByRole('button', { name: `open ${title}` }).first().click()
// A person's mouse: raw clicks on the box, the word and the middle of the row, each told with what lies there.
const pick = async (name, last = 'row') => {
  const box = page.getByRole('checkbox', { name }).first(), row = page.locator('.harness-ui-ask-option', { hasText: name }).first()
  const at = { box, word: row.getByText(name, { exact: true }).first(), row: row.locator('label').first() }
  await row.scrollIntoViewIfNeeded()
  for (const [where, target] of Object.entries(at).sort(([a]) => (a === last ? 1 : -1))) {
    await wait(400)
    const b = await target.boundingBox()
    if (!b) { check(`${name}: there is a ${where} to click`, false); continue }
    const x = b.x + b.width / 2, y = b.y + b.height / 2, before = await box.isChecked()
    const lies = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName.toLowerCase()}.${e.className?.baseVal ?? e.className}`.slice(0, 90) : 'nothing' }, [x, y])
    await page.mouse.click(x, y); await wait(300)
    const turned = (await box.isChecked()) !== before
    console.log(`      ${name}, ${where} at ${Math.round(x)},${Math.round(y)} (${Math.round(b.width)}x${Math.round(b.height)}): ${lies}`)
    check(`${name}: a click on the ${where} turns it`, turned)
    const why = await target.click({ timeout: 2_500, trial: true }).then(() => 'would click', (error) => error.message.split('\n').slice(0, 16).join(' / '))
    console.log(`      Playwright there: ${why}`)
  }
  if (!(await box.isChecked())) { await box.focus(); await page.keyboard.press('Space') }
  check(`${name} is picked`, await box.isChecked())
}
const composer = page.getByLabel('message composer').first()
await page.goto('http://127.0.0.1:49721/', { timeout: 90_000 })
await composer.waitFor({ timeout: 60_000 })
// The chat alone, so that its cards have room.
await page.getByRole('button', { name: 'close panel' }).last().click().catch(() => {})

await part('question', async () => {
  await send('ask', 'Bookings store', 'Which store should the bookings use?')
  await open('Bookings store')
  await page.getByText('Where should the bookings be kept?').first().waitFor({ timeout: 40_000 })
  await shot('1-question')
  writeFileSync(`${logs}/question-card.txt`, await page.locator('body').ariaSnapshot())
  await pick('Postgres')
  await pick('Start empty')
  await shot('2-picked')
  await page.getByRole('button', { name: /^Send( 2 answers)?$/ }).first().click()
  await page.getByText('Postgres it is.').first().waitFor({ timeout: 30_000 })
  await shot('3-answered')
  check('the question’s turn completed', (await ended('ask')).status === 'completed')
})
await part('sub-agent', async () => {
  await send('helper', 'Release notes', 'Have a helper write the release notes.')
  await open('Release notes')
  await page.getByText(/Sub-agent .release notes./).first().waitFor({ timeout: 60_000 })
  await shot('4-sub-agent-asks')
  await pick('Yes, just this once')
  await page.getByRole('button', { name: 'Send', exact: true }).first().click()
  await page.getByText('The release notes are written.').first().waitFor({ timeout: 60_000 })
  await shot('5-sub-agent-done')
  check('the sub-agent’s turn completed', (await ended('helper')).status === 'completed')
  const { sessions } = await call('session::list', { limit: 50 })
  const child = sessions?.find((s) => s.metadata?.parent_session_id === 'helper' || s.parent_session_id === 'helper')
  check('it has a chat below this one', !!child, sessions?.map((s) => [s.session_id, s.title, s.metadata]))
  if (child) { const wrote = JSON.stringify(await said(child.session_id)); check('with its words', wrote.includes('The notes are in notes.txt'), wrote) }
  await page.getByRole('button', { name: /release notes sub-agent/i }).first().click()
  await shot('6-sub-agents-chat')
})
await part('commands', async () => {
  await send('slash', 'Commands', 'Hello')
  await open('Commands'); await ended('slash')
  await composer.click(); await composer.pressSequentially('/'); await shot('7-menu'); await page.keyboard.press('Backspace')
  for (const [text, answer, name] of [['/status', /Codex's session/, '8-status'], ['/plan', /Plan mode is on/, '9-plan'], ['/plan the move', /First the tables/, '10-plans'], ['/review', /greeting has no name/, '11-review'], ['/compact', /compacted the conversation/, '12-compact']]) {
    await composer.click(); await composer.pressSequentially(text); await wait(300); await page.getByRole('button', { name: 'send message' }).first().click()
    await page.getByText(answer).first().waitFor({ timeout: 40_000 }).then(() => check(text, true), async () => check(text, false, (await said('slash')).slice(-3)))
    check(`${text} ended`, (await ended('slash')).status === 'completed')
    await shot(name)
  }
})
await part('by keyboard', async () => {
  // Only told, not judged: what Enter does with the menu open.
  await composer.click(); await composer.pressSequentially('/skills')
  for (const keys of [['Enter'], ['Enter'], ['Enter'], ['Escape', 'Enter']]) {
    for (const key of keys) await page.keyboard.press(key)
    await wait(1500)
    const sent = (await said('slash')).some((e) => JSON.stringify(e.message?.content ?? '').includes('/skills'))
    console.log(`      after ${keys.join(' + ')}: ${sent ? 'sent' : `not sent, the box holds ${JSON.stringify(await composer.innerText())}`}`)
    if (sent) break
  }
  await shot('13-keyboard')
})
await browser.close()
console.log(bad ? `${bad} not as expected` : 'all as expected')
process.exit(bad ? 1 : 0)
