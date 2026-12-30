// Messages in the corner of a running console. What sends them is made up here; the page is this commit's.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const chat = call('session::create', { title: 'Release 2.4', kind: 'user' }).session_id
call('session::create', { title: 'Plan the garden', kind: 'user' })
const iii = registerWorker(E, { workerName: 'notifications' })
let open = [], revision = Date.now()
iii.registerFunction('notifications::present', async () => ({ notifications: open }))
for (const it of ['shown', 'close']) iii.registerFunction(`notifications::${it}`, async () => ({ ok: true }))
iii.registerFunction('notifications::on-changed', async (event) => event)
iii.registerFunction('notifications::on-settings-changed', async (event) => event)
iii.registerFunction('notifications::settings::get', async ({ session_id }) => ({ session_id, holds: { on: true, by: 'nobody', how: 'loud' }, questions: 'loud' }))
const send = async (words) => {
  revision += 1
  const notification = { id: `n${revision}`, by_agent: true, topic: 'build-red', urgency: 'normal', revision, news: revision, at_ms: Date.now(), ...words }
  open = [notification]
  await iii.trigger({ function_id: 'notifications::on-changed', payload: { op: 'show', notification, all: true } })
}
const clear = async () => {
  const [{ id }] = open; open = []; revision += 1
  await iii.trigger({ function_id: 'notifications::on-changed', payload: { op: 'take-back', id, revision } })
}
await new Promise((done) => setTimeout(done, 2000))
const failed = []
const check = (what, ok, saw) => { console.log(ok ? 'ok    ' : 'FAILED', what, ok ? '' : JSON.stringify(saw)); if (!ok) failed.push(what) }
const browser = await chromium.launch()
try {
  for (const [form, theme, size] of [['desktop', 'dark', { width: 1280, height: 800 }], ['desktop', 'light', { width: 1280, height: 800 }], ['phone', 'light', { width: 412, height: 915 }]]) {
    const context = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 2, isMobile: form === 'phone', hasTouch: form === 'phone' })
    const page = await context.newPage(), errors = []
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
    await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
    await page.getByText(form === 'phone' ? 'New session' : 'Plan the garden').first().waitFor({ timeout: 180000 }); await page.waitForTimeout(2500)
    const toast = (text) => page.locator('[data-toast-content]').filter({ hasText: text }).first()
    await send({ title: 'The build failed', text: 'Two tests in the payment worker', session_id: chat })
    await toast('The build failed').waitFor({ timeout: 20000 }); await page.waitForTimeout(900)
    const words = await toast('The build failed').innerText()
    check(`${form} ${theme}: it says that it's a chat's name`, /From the chat “Release 2\.4”/.test(words), words)
    await page.screenshot({ path: `${OUT}/toast-${form}-${theme}.png` })
    check(`${form} ${theme}: nothing is wider than the window`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), null)
    check(`${form} ${theme}: no error in the page`, !errors.length, errors)
    await clear(); await context.close()
  }
} catch (e) { failed.push(String(e.message).slice(0, 400)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here.png` }).catch(() => {}) }
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
