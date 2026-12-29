// One browser chooses a chat list, the other follows: made-up chats in a running console.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2], ENTRY = 'console-chat-list'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }) || 'null')
// The released ADE worker doesn't have the entry yet: the same one as parts.rs.
call('configuration::ensure', { id: ENTRY, name: 'Chat list', description: 'Which look is drawn', initial_value: null, metadata: { iii_console: 'part' }, schema: { type: ['string', 'null'], pattern: '^(ade:|[^\\s/:]+/)[a-z][a-z0-9-]*$', maxLength: 200, default: null } })
const stored = () => call('configuration::get', { id: ENTRY, raw: true }).value
const worker = spawn('node', [process.argv[3]], { env: { ...process.env, III_URL: E, III_ENGINE_WS_URL: E }, stdio: 'ignore' })
process.on('exit', () => worker.kill('SIGINT'))
for (const title of ['Plan the harbour tour', 'Release notes for 2.4', 'Refund in the right currency']) {
  const { session_id } = call('session::create', { title, kind: 'user', metadata: {} })
  call('session::append', { session_id, message: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: title }] } })
}
const failed = []
const check = async (what, wait) => { try { await wait; console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const is = (what, yes) => check(what, yes ? Promise.resolve() : Promise.reject(new Error('no')))
const browser = await chromium.launch()
const open = async (viewport, theme) => { const page = await (await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: 2 })).newPage(); page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`)); await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' }); await page.getByRole('button', { name: /^open Refund/ }).first().waitFor({ timeout: 180000 }); return page }
const wide = { width: 1280, height: 800 }
const drawn = (page) => page.locator('[data-iii-ui="chat-lists"]').first(), own = (page) => page.locator('.conversation-list-scroll').first()
const heading = (page) => page.locator('[data-iii-ui="chat-lists"] h2').first(), asks = (page) => page.getByText('Another device or program chose').first()
try {
  const one = await open(wide, 'dark'), two = await open(wide, 'light')
  const choose = async (name) => { await one.goto(`${U}#/configuration`); await one.getByRole('combobox', { name: 'Chat list' }).click(); await one.getByRole('option', { name }).click(); await one.waitForTimeout(800); await one.goto(U) }
  await choose(/By what they do/)
  await check('the browser that chose draws it at once', drawn(one).waitFor({ timeout: 20000 }))
  await is('the engine has it', stored() === 'chat-lists/focus')
  await check('the other browser asks', asks(two).waitFor({ timeout: 20000 })); await is('and still draws its own', await own(two).isVisible())
  if (await asks(two).count() === 0) { await two.reload(); await two.waitForTimeout(5000); await is('it asks at least after a reload', await asks(two).count() > 0) }
  await two.waitForTimeout(800); await two.screenshot({ path: `${OUT}/asks.png` })
  await two.getByRole('button', { name: 'Use it' }).click(); await check('after "Use it" it draws the list', heading(two).waitFor({ timeout: 10000 })); await is('the question is gone', await asks(two).count() === 0)
  await two.reload(); await check('also after a reload, without a question', heading(two).waitFor({ timeout: 40000 }))
  await choose("The ADE's own"); await check("back to the ADE's own: the other follows without a question", own(two).waitFor({ timeout: 20000 })); await is('no question', await asks(two).count() === 0)
  await choose(/Only titles/); await check('another list of the worker: it asks again', asks(two).waitFor({ timeout: 20000 }))
  await two.waitForTimeout(800); await two.getByRole('button', { name: 'No', exact: true }).click(); await is('after "No" its own stays', await own(two).isVisible() && await asks(two).count() === 0)
  call('configuration::set', { id: ENTRY, value: 'chat-lists/focus' }); await check('set by a program to the one agreed to: drawn', heading(two).waitFor({ timeout: 20000 }))
  call('configuration::set', { id: ENTRY, value: 'chat-lists/titles' }); await check('set to the refused one: its own', own(two).waitFor({ timeout: 20000 })); await two.waitForTimeout(1500); await is('and no second question', await asks(two).count() === 0)
  const three = await open({ width: 390, height: 844 }, 'dark').catch(() => null); if (three) { await three.waitForTimeout(500); await three.screenshot({ path: `${OUT}/asks-phone.png` }) }
} catch (e) { failed.push(String(e.message).slice(0, 400)); console.log('STOPPED', String(e.message).slice(0, 400)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-${Math.random().toString(36).slice(2, 6)}.png` }).catch(() => {}) }
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be'); await browser.close(); process.exit(failed.length ? 1 : 0)
