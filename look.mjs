// What an empty chat shows, in a running console: two looks of the console's own and two of a made-up worker.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2], ENTRY = 'console-empty-chat'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }) || 'null')
// The released ADE worker doesn't have the entry yet: the same one as parts.rs.
call('configuration::ensure', { id: ENTRY, name: 'Empty chat', description: 'Which look is drawn', initial_value: null, metadata: { iii_console: 'part' }, schema: { type: ['string', 'null'], pattern: '^(ade:|[^\\s/:]+/)[a-z][a-z0-9-]*$', maxLength: 200, default: null } })
const start = () => spawn('node', ['worker.mjs'], { env: { ...process.env, III_URL: E }, stdio: 'ignore' })
let worker = start(); process.on('exit', () => worker.kill('SIGINT'))
const failed = []
const is = (what, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', what, more); if (!ok) failed.push(what) }
const gone = async (what, wait) => { try { await wait; is(what, true) } catch (e) { is(what, false, String(e.message).split('\n')[0]) } }
const browser = await chromium.launch()
const SIZES = [['1440', { width: 1440, height: 900 }, 'dark', false], ['1440-light', { width: 1440, height: 900 }, 'light', false], ['412', { width: 412, height: 915 }, 'dark', true]]
const heading = (page) => page.locator('.chat-welcome-heading h1').first()
const box = (page) => page.locator('.chat-conversation-body footer [contenteditable="true"]').first()
const below = (page) => page.locator('.composer-suggestions').first()
async function open([, viewport, colorScheme, phone]) {
  const page = await (await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })).newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => { if (!/made to break/.test(e.message)) failed.push(`page error: ${e.message.slice(0, 160)}`) })
  await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
  await heading(page).waitFor({ timeout: 90000 }).catch(() => page.getByRole('button', { name: /^new chat/i }).first().click().catch(() => {}))
  await heading(page).waitFor({ timeout: 60000 })
  return page
}
// As a person does, in Settings.
async function pick(page, option, shot) {
  await page.goto(`${U}#/configuration`)
  const field = page.getByRole('combobox', { name: 'Empty chat', exact: true })
  await field.waitFor({ timeout: 60000 }); await field.click(); await page.waitForTimeout(400)
  if (shot) await page.screenshot({ path: `${OUT}/${shot}.png` })
  await page.getByRole('option', { name: option }).click(); await page.waitForTimeout(800)
  await page.goto(U); await heading(page).waitFor()
}
const middle = (page) => box(page).evaluate((el) => Math.round(el.getBoundingClientRect().top))
try {
  for (const size of SIZES) {
    const [name] = size
    call('configuration::set', { id: ENTRY, value: null })
    const page = await open(size)
    is(`${name}: nothing chosen, nothing around it`, await page.locator('[data-empty-chat]').count() === 0 && await below(page).isVisible())
    await page.screenshot({ path: `${OUT}/own-${name}.png` })
    await pick(page, 'Only the question', name === '1440' ? 'settings' : undefined)
    is(`${name}: only the question`, await heading(page).isVisible() && await page.getByText('See what iii can do').count() === 0)
    await page.screenshot({ path: `${OUT}/question-${name}.png` })
    await pick(page, /^Harbour/)
    const tile = page.locator('[data-piece]', { hasText: 'Review my changes' })
    await gone(`${name}: the worker's look is drawn`, tile.waitFor())
    is(`${name}: and the question with it`, await page.locator('[data-harbour] h1').isVisible())
    await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/worker-${name}.png` })
    is(`${name}: nothing is wider than the chat`, await page.locator('.chat-conversation-body').first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const top = await middle(page)
    await (name === '412' ? tile.tap() : tile.click())
    await gone(`${name}: a press puts the words in the message box`, box(page).getByText(/Review my current changes/).waitFor())
    if (name !== '412') is(`${name}: the message box stays where it is`, Math.abs(await middle(page) - top) <= 2, `${top} -> ${await middle(page)}`)
    await page.screenshot({ path: `${OUT}/pressed-${name}.png` })
    is(`${name}: nothing was sent`, await page.locator('[data-message-role=user]').count() === 0)
    await page.context().close()
  }
  const page = await open(SIZES[0])
  // Words that stand there already stay, whatever is chosen meanwhile.
  await box(page).click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Delete'); await page.keyboard.insertText('half a sentence')
  for (const value of ['ade:question', 'look-try/harbour', 'ade:own']) { call('configuration::set', { id: ENTRY, value }); await page.waitForTimeout(1500); is(`${value}: typed words stay`, (await box(page).innerText()).trim() === 'half a sentence') }
  await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Delete')
  await pick(page, /^Broken/)
  await gone('a look that breaks says so', page.getByText('Broken stopped working.').last().waitFor())
  is("and the console's own stands in both places", await heading(page).isVisible() && await page.getByText('See what iii can do').isVisible() && await page.locator('[data-broken]').count() === 0)
  await page.screenshot({ path: `${OUT}/broken.png` })
  await pick(page, /^Harbour/)
  worker.kill('SIGINT')
  await gone('a worker that leaves is missed', page.getByText(/isn't running\./).last().waitFor({ timeout: 30000 }))
  is('the question is still there', await heading(page).isVisible())
  await page.screenshot({ path: `${OUT}/worker-gone.png` })
  worker = start()
  await gone('and its look comes back with it', page.locator('[data-harbour]').waitFor({ timeout: 60000 }))
} catch (e) { failed.push(e.message); console.log(e) }
await browser.close()
console.log(failed.length ? `${failed.length} FAILED:\n${failed.join('\n')}` : 'ALL OK')
process.exit(failed.length ? 1 : 0)
