// Two browsers and one engine: a sound turned off in one is off in the other. With the ADE worker of this commit.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/#/configuration', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const value = (id) => call('configuration::get', { id, raw: true }).value
const failed = []
const check = async (what, run) => { try { if ((await run()) === false) throw new Error('not so'); console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const until = async (test) => { for (let i = 0; i < 40; i++) { if (test()) return true; await new Promise((r) => setTimeout(r, 250)) } return false }
const browser = await chromium.launch()
const open = async (old = {}, phone = false) => {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, colorScheme: phone ? 'light' : 'dark', deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })
  await context.addInitScript((keys) => { if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); for (const [k, v] of Object.entries(keys)) localStorage.setItem(k, v) } }, old)
  const page = await context.newPage()
  page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
  await page.goto(U, { waitUntil: 'domcontentloaded', timeout: 180000 })
  await page.getByRole('switch', { name: 'All sounds' }).waitFor({ timeout: 90000 })
  return page
}
const is = (page, name, on) => page.locator(`[role=switch][aria-label="${name}"][aria-checked="${on}"]`).waitFor({ timeout: 12000 })
for (const id of ['console-sounds', 'console-sounds-clicks', 'console-sounds-done']) await check(`the engine has ${id}, not chosen yet`, async () => value(id) === null)
const first = await open({ 'iii-ui-sounds-enabled': 'false' })
await check('the first browser brings its old choice along', () => until(() => value('console-sounds-clicks') === 'off'))
const second = await open({ 'iii-ui-sounds-enabled': 'true' }, true)
await check('a second browser follows it, whatever it had', () => is(second, 'Clicks', false))
const quiet = await open({ 'iii-completion-bell-enabled': 'false' })
await check('a browser whose bell was off keeps it off', () => is(quiet, 'A chat is done', false))
await check('and silences no other one', async () => { await is(first, 'A chat is done', true); return value('console-sounds-done') === null })
await first.getByRole('switch', { name: 'All sounds' }).click()
await check('All sounds off reaches the engine', () => until(() => value('console-sounds') === 'off'))
await check('and the other browser, without a reload', () => is(second, 'All sounds', false))
await check('its kinds can then not be changed', () => second.getByRole('switch', { name: 'A chat is done' }).isDisabled())
await first.locator('#settings-general-notifications').scrollIntoViewIfNeeded(); await second.locator('#settings-general-notifications').scrollIntoViewIfNeeded()
await first.screenshot({ path: `${OUT}/sounds-off-desk-dark.png` }); await second.screenshot({ path: `${OUT}/sounds-off-phone-light.png` })
call('configuration::set', { id: 'console-sounds', value: 'on' })
await check('a change from elsewhere shows in both', () => Promise.all([is(first, 'All sounds', true), is(second, 'All sounds', true)]))
await first.screenshot({ path: `${OUT}/sounds-on-desk-dark.png` })
await first.reload(); await check('still so after a reload', () => Promise.all([is(first, 'All sounds', true), is(first, 'Clicks', false)]))
await first.goto('http://127.0.0.1:27633/#/configuration/all-workers'); await first.waitForTimeout(4000)
await check('the entries are not in the list of workers', async () => (await first.getByText('A chat is done').count()) === 0)
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be'); await browser.close(); process.exit(failed.length ? 1 : 0)
