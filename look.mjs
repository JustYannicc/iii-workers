// "Write a text" and Settings > Writing in a running console: iii's released workers, `writing` and the page from source, a made-up model.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', [, , OUT, WRITING, PROMPTS] = process.argv
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const log = openSync(`${OUT}/writing.log`, 'a')
const worker = spawn(WRITING, ['--url', E], { env: { ...process.env, III_URL: E, III_ENGINE_WS_URL: E }, stdio: ['ignore', log, log] })
process.on('exit', () => worker.kill('SIGINT'))
const prompts = () => (existsSync(PROMPTS) ? readFileSync(PROMPTS, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.stringify(JSON.parse(line).asked)) : []).filter((one) => one.includes('<draft>'))
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const failed = [], noise = new Set()
const check = async (what, run) => { try { await (typeof run === 'function' ? run() : run); console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, '|', String(e.message).split('\n').slice(0, 3).join(' ').slice(0, 400)) } }
const is = (yes, why) => { if (!yes) throw new Error(why) }
const NOTE = 'tell Ada the meeting tomorrow moves from 2 to 3 pm, same room, bring the winter sale numbers'
const { session_id } = call('session::create', { title: 'Plan the winter sale', kind: 'user', metadata: {} })
call('session::append', { session_id, message: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: 'Plan the winter sale' }] } })
let kinds
for (let i = 0; i < 40 && !kinds?.some(({ id }) => id === 'email'); i++) { try { kinds = call('writing::kinds', {}).kinds } catch { /* not there yet */ } await pause(1000) }
console.log('kinds:', kinds?.map(({ id, worker: of, running }) => `${id} (${of}${running ? '' : ', off'})`).join(', '))
// The made-up model isn't in the worker's own order, so it is chosen, as a person would.
for (let i = 0; i < 30; i++) { const { models = [] } = call('router::models::list', {}); if (models.some(({ id }) => id === 'made-up-small')) break; if (i === 29) console.log('models:', JSON.stringify(models).slice(0, 400)); await pause(1000) }
const now = call('configuration::get', { id: 'writing', raw: true }); console.log('settings before:', JSON.stringify(now.value).slice(0, 300))
call('configuration::set', { id: 'writing', value: { ...now.value, model: 'openai::made-up-small' } })
const browser = await chromium.launch()
const open = async (size, theme, phone = false) => {
  const context = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone, permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
  page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 200)))
  return page
}
const fits = (page) => page.evaluate(() => { const wide = document.documentElement.scrollWidth - innerWidth; if (wide > 0) throw new Error(`the page is ${wide} px too wide`) })
const inside = (box) => box.evaluate((el) => {
  const all = el.getBoundingClientRect()
  if (all.left < 0 || all.right > innerWidth || all.top < 0 || all.bottom > innerHeight) throw new Error(`window outside: ${JSON.stringify(all)}`)
  if (el.scrollWidth > el.clientWidth) throw new Error(`scrolls sideways: ${el.scrollWidth} in ${el.clientWidth}`)
  for (const one of el.querySelectorAll('button, textarea')) { const r = one.getBoundingClientRect(); if (r.width && (r.left < all.left - 1 || r.right > all.right + 1)) throw new Error(`"${one.textContent}" stands out`) }
})
const SETTINGS = `${U}#/configuration/workers/writing`
const desktop = { width: 1280, height: 860 }, phoneSize = { width: 390, height: 844 }
try {
  const warm = await open(desktop, 'light'); await warm.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
  await check('the page opens with the chat', warm.getByRole('button', { name: /^open Plan the winter/ }).first().waitFor({ timeout: 180000 })); await warm.context().close()
  for (const [form, size, theme] of [['desktop-light', desktop, 'light'], ['desktop-dark', desktop, 'dark'], ['phone-dark', phoneSize, 'dark'], ['phone-light', phoneSize, 'light']]) {
    const phone = form.startsWith('phone'), page = await open(size, theme, phone)
    try {
    const shot = (name) => page.waitForTimeout(500).then(() => page.screenshot({ path: `${OUT}/${form}-${name}.png` }))
    const place = `ada/${form}`
    console.log(`--- ${form}`)
    // Settings: another place with a style of its own.
    await page.goto(SETTINGS, { waitUntil: 'domcontentloaded' })
    const another = page.getByRole('heading', { name: 'Different in another place' }).or(page.getByText('Different in another place', { exact: true })).first()
    await check('settings: the section is there', another.waitFor({ timeout: 60000 }))
    await shot('1-settings-top')
    for (const kind of ['Email', 'Chat message', 'Calendar invitation', 'Ticket', 'Release notes']) await check(`settings: ${kind} is a kind`, page.getByRole('button', { name: new RegExp(`^${kind}`) }).first().waitFor({ timeout: 8000 }))
    await another.scrollIntoViewIfNeeded()
    const name = page.getByPlaceholder('owner/name')
    await name.fill('no repository'); await page.getByRole('button', { name: 'Add', exact: true }).click()
    await check('settings: a wrong name says what to type', page.getByText('Type its name, such as owner/name.').waitFor({ timeout: 5000 }))
    if (!phone) await check('settings: adding a place takes one row', async () => { const tops = await Promise.all([name, page.getByRole('button', { name: 'Add', exact: true })].map(async (one) => { const b = await one.boundingBox(); return b.y + b.height / 2 })); is(Math.abs(tops[0] - tops[1]) < 6, `the middles are ${tops}`) })
    await shot('2-settings-wrong')
    await name.fill(`https://github.com/${place}.git`); await name.press('Enter')
    const card = page.getByRole('button', { name: new RegExp(`^${place}`) }).first()
    await check('settings: a pasted address becomes owner/name', card.waitFor({ timeout: 8000 }))
    await check('settings: its card has the focus', async () => is(await card.evaluate((el) => el === document.activeElement), 'focus is elsewhere'))
    const style = page.locator(`[id*="${place}.style"], [name*="${place}.style"]`).first()
    await check('settings: a style is typed there', async () => { const field = (await style.count()) ? style : page.getByLabel('Your style').last(); await field.fill(`only lowercase in ${form}`); await field.scrollIntoViewIfNeeded() })
    await shot('3-settings-place')
    await check('settings: nothing stands out', fits(page))
    await page.getByRole('button', { name: 'Save changes' }).first().click()
    await check('settings: saved', async () => { for (let i = 0; i < 20; i++) { if (JSON.stringify(call('configuration::get', { id: 'writing', raw: true })).includes(`only lowercase in ${form}`)) return; await pause(500) } throw new Error('not in the configuration') })
    await page.goto('about:blank'); await page.goto(SETTINGS, { waitUntil: 'domcontentloaded' })
    await check('settings: still there after a reload', page.getByRole('button', { name: new RegExp(`^${place}`) }).first().waitFor({ timeout: 40000 }))
    // The window, out of an open chat.
    await page.goto('about:blank'); await page.goto(U, { waitUntil: 'domcontentloaded' })
    if (phone) await page.getByRole('button', { name: /chats|back/i }).first().click({ timeout: 60000 }).catch(() => {})
    await page.getByRole('button', { name: /^open Plan the winter/ }).first().click({ timeout: 60000 })
    const box = page.locator('[contenteditable="true"]').first()
    await box.waitFor({ timeout: 30000 })
    await page.waitForTimeout(1500)
    await page.keyboard.press('Control+k')
    const palette = page.getByRole('dialog').first()
    await palette.waitFor()
    await page.keyboard.type('write')
    const row = page.locator('[data-palette-index]').filter({ hasText: 'Write a text' }).first()
    await check('palette: "write" finds the window', row.waitFor({ timeout: 10000 }))
    await shot('4-palette')
    await row.click()
    const dialog = page.getByRole('dialog').filter({ hasText: 'Nothing is sent.' })
    await check('window: it opens', dialog.waitFor({ timeout: 10000 }))
    const note = dialog.getByLabel('What do you want to say?'), text = dialog.getByLabel('The text', { exact: true }), press = (label) => dialog.getByRole('button', { name: label, exact: true }).click()
    const becomes = (start, ms = 30000) => page.waitForFunction(([field, wanted]) => [...document.querySelectorAll('textarea')].some((one) => one.id.endsWith(field) && one.value.startsWith(wanted)), ['-text', start], { timeout: ms })
    await check('window: the note has the focus', async () => is(await note.evaluate((el) => el === document.activeElement), 'focus is elsewhere'))
    await check('window: Email is chosen', dialog.getByRole('combobox', { name: 'Kind of text' }).filter({ hasText: 'Email' }).waitFor({ timeout: 8000 }))
    await shot('5-window-empty')
    await note.fill(NOTE); let before = prompts().length
    await press('Generate'); await check('window: says that it writes', dialog.getByText('Writing…').waitFor({ timeout: 3000 })); await shot('6-window-writing')
    await check('window: Generate writes a text', becomes('Meeting moved to 3 pm\n\nHi Ada,\n\nour meeting tomorrow moves from')); await shot('7-window-written')
    await check('window: it fits', inside(dialog)); await check('window: the page behind fits', fits(page))
    await check('model: got the note and no style of another place', async () => { const asked = prompts().slice(before); is(asked.length === 1, `${asked.length} calls`); is(asked[0].includes(NOTE), 'no note'); is(!asked[0].includes('only lowercase'), 'a style nobody chose') })
    await press('Shorter'); await check('window: Shorter', becomes('Meeting moved to 3 pm\n\nHi Ada,\n\nour meeting tomorrow moves to')); await shot('8-window-shorter')
    await press('Undo'); await check('window: Undo brings the longer one back', becomes('Meeting moved to 3 pm\n\nHi Ada,\n\nour meeting tomorrow moves from', 3000))
    await press('Redo'); await check('window: Redo', becomes('Meeting moved to 3 pm\n\nHi Ada,\n\nour meeting tomorrow moves to', 3000))
    await press('Try again'); await check('window: Try again', becomes('Tomorrow at 3 pm'))
    await text.fill('My own words'); await press('Undo'); await press('Redo')
    await check('window: what I typed comes back too', becomes('My own words', 3000))
    await check('window: the note is as I wrote it', async () => is((await note.inputValue()) === NOTE, await note.inputValue()))
    await press('Copy'); await check('window: Copy says so', dialog.getByText('Copied', { exact: true }).waitFor({ timeout: 5000 }))
    await check('window: the clipboard has it', async () => { const got = await page.evaluate(() => navigator.clipboard.readText()); is(got === 'My own words', got) })
    // Whose settings count.
    before = prompts().length
    await dialog.getByRole('combobox', { name: 'Whose settings count' }).click(); await shot('9-window-places')
    await (phone ? page.locator('label').filter({ hasText: place }) : page.getByRole('option', { name: new RegExp(place) })).first().click(); await press('Generate'); await becomes('Meeting moved to 3 pm').catch(() => {})
    await check('model: got the style of the chosen place and no earlier text', async () => { const asked = prompts().slice(before); is(asked.length === 1, `${asked.length} calls`); is(asked[0].includes(`only lowercase in ${form}`), 'without the style'); is(!asked[0].includes('My own words'), 'with the earlier text') })
    await press('It answers somebody'); await dialog.getByLabel('The text it answers').fill('Can we meet at 2?'); await shot('10-window-answer')
    await check('window: it still fits', inside(dialog))
    await press('Into the chat')
    await check('chat: the text stands in the message box', async () => { await dialog.waitFor({ state: 'detached', timeout: 5000 }); await page.waitForFunction(() => [...document.querySelectorAll('[contenteditable="true"]')].some((one) => one.textContent.includes('Hi Ada')), null, { timeout: 8000 }) })
    await check('chat: nothing was sent', async () => { const all = JSON.stringify(call('session::messages', { session_id })); is(!all.includes('Hi Ada'), 'it was sent') })
    await shot('11-in-the-chat')
    } catch (e) { failed.push(`${form} stopped: ${String(e.message).slice(0, 500)}`); await page.screenshot({ path: `${OUT}/${form}-stopped.png` }).catch(() => {}) }
    await page.context().close()
  }
  // The worker is gone: the window says so and keeps the note.
  const page = await open(desktop, 'dark'); await page.goto(U, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /^open Plan the winter/ }).first().click({ timeout: 60000 }); await page.waitForTimeout(1500)
  await page.keyboard.press('Control+k'); await page.getByRole('dialog').first().waitFor(); await page.keyboard.type('mail')
  await page.locator('[data-palette-index]').filter({ hasText: 'Write: Email' }).first().click()
  const dialog = page.getByRole('dialog').filter({ hasText: 'Nothing is sent.' }); await dialog.getByLabel('What do you want to say?').fill(NOTE)
  worker.kill('SIGINT'); await page.waitForTimeout(2500)
  if (await dialog.isVisible()) { await dialog.getByRole('button', { name: 'Generate' }).click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(4000); console.log('worker gone, the window says:', (await dialog.innerText()).replaceAll('\n', ' | ')) } else console.log('worker gone: the window closed with it')
  await page.screenshot({ path: `${OUT}/worker-gone.png` })
} catch (e) { failed.push(String(e.message).slice(0, 600)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${Date.now()}.png` }).catch(() => {}) }
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
