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
const said = []
const tell = async (page, when) => {
  const now = await page.evaluate(() => ({ kept: Object.fromEntries(Object.entries(localStorage).filter(([k]) => /iii-part|starting/.test(k))), busy: document.querySelectorAll('[aria-busy=true]').length, areas: [...document.querySelectorAll('[data-empty-chat]')].map((a) => a.outerHTML.slice(0, 400)), status: [...document.querySelectorAll('[role=status]')].map((n) => n.textContent).filter(Boolean), at: Date.now() }))
  console.log(`--- ${when}\n${JSON.stringify(now, null, 1)}\n${said.splice(0).join('\n')}`)
}
try {
  for (const [name, wait] of [['at once', 0], ['after a while', 6000]]) {
    const page = await open(SIZES[0])
    page.on('console', (m) => said.push(`${m.type()}: ${m.text().slice(0, 300)}`))
    await pick(page, /^Harbour/)
    await page.locator('[data-harbour]').waitFor()
    await page.waitForTimeout(wait)
    await tell(page, `${name}: drawn`)
    worker.kill('SIGINT')
    await gone(`${name}: the worker that leaves is missed`, page.getByText(/isn't running\./).last().waitFor({ timeout: 30000 }))
    await page.waitForTimeout(2000); await tell(page, `${name}: gone`)
    worker = start()
    await gone(`${name}: and its look comes back with it`, page.locator('[data-harbour]').waitFor({ timeout: 30000 }))
    await tell(page, `${name}: back, or not`); await page.screenshot({ path: `${OUT}/back-${name.replaceAll(' ', '-')}.png` })
    await page.reload(); await page.waitForTimeout(5000); await tell(page, `${name}: after a reload`)
    await page.context().close()
  }
} catch (e) { failed.push(e.message); console.log(e) }
await browser.close()
console.log(failed.length ? `${failed.length} FAILED:\n${failed.join('\n')}` : 'ALL OK')
process.exit(failed.length ? 1 : 0)
