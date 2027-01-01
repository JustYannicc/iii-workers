// "Write a text" and Settings > LLM Router in a running console: iii's released workers, `llm-router` and the page from source, a made-up model.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', [, , OUT, PROMPTS] = process.argv
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const prompts = () => (existsSync(PROMPTS) ? readFileSync(PROMPTS, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.stringify(JSON.parse(line).asked)) : []).filter((one) => one.includes('<draft>'))
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const failed = [], noise = new Set()
const check = async (what, run) => { try { await (typeof run === 'function' ? run() : run); console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, '|', String(e.message).split('\n').slice(0, 3).join(' ').slice(0, 400)) } }
const is = (yes, why) => { if (!yes) throw new Error(why) }
const NOTE = 'tell Ada the meeting tomorrow moves from 2 to 3 pm, same room, bring the winter sale numbers'
const { session_id } = call('session::create', { title: 'Plan the winter sale', kind: 'user', metadata: {} })
call('session::append', { session_id, message: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: 'Plan the winter sale' }] } })
let kinds
for (let i = 0; i < 40 && !kinds?.some(({ id }) => id === 'email'); i++) { try { kinds = call('router::kinds', {}).kinds } catch { /* not there yet */ } await pause(1000) }
console.log('kinds:', kinds?.map(({ id, worker: of, running }) => `${id} (${of}${running ? '' : ', off'})`).join(', '))
// The made-up model isn't in the worker's own order, so it is chosen, as a person would.
for (let i = 0; i < 30; i++) { const { models = [] } = call('router::models::list', {}); if (models.some(({ id }) => id === 'made-up-small')) break; if (i === 29) console.log('models:', JSON.stringify(models).slice(0, 400)); await pause(1000) }
const ID = call('configuration::list', {}).configurations.map(({ id }) => id).find((id) => /llm-router$/.test(id)); console.log('entry:', ID)
const settings = () => call('configuration::get', { id: ID, raw: true }).value ?? {}
const kept = Object.keys(settings()); console.log('settings before:', kept.join(', '))
call('configuration::set', { id: ID, value: { ...settings(), writing: { model: 'openai::made-up-small' } } })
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
const SETTINGS = `${U}#/configuration/workers/${ID}`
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
    await name.fill('no repository'); await name.locator('..').getByRole('button', { name: 'Add', exact: true }).click()
    await check('settings: a wrong name says what to type', page.getByText('Type its name, such as owner/name.').waitFor({ timeout: 5000 }))
    if (!phone) await check('settings: adding a place takes one row', async () => { const tops = await Promise.all([name, name.locator('..').getByRole('button', { name: 'Add', exact: true })].map(async (one) => { const b = await one.boundingBox(); return b.y + b.height / 2 })); is(Math.abs(tops[0] - tops[1]) < 6, `the middles are ${tops}`) })
    await shot('2-settings-wrong')
    await name.fill(`https://github.com/${place}.git`); await name.press('Enter')
    const card = page.getByRole('button', { name: new RegExp(`^${place}`) }).first()
    await check('settings: a pasted address becomes owner/name', card.waitFor({ timeout: 8000 }))
    await check('settings: its card has the focus', async () => is(await card.evaluate((el) => el === document.activeElement), 'focus is elsewhere'))
    const style = page.locator(`[id*="${place}.style"], [name*="${place}.style"]`).first()
    await check('settings: a style is typed there', async () => { const field = (await style.count()) ? style : page.getByLabel('Your style').last(); await field.fill(`only lowercase in ${form}`); await field.scrollIntoViewIfNeeded() })
    await check('settings: an example and words are typed there', async () => {
      await page.getByRole('button', { name: 'Add example', exact: true }).last().click()
      const example = page.getByRole('textbox', { name: 'Example 1', exact: true }).last(); await example.waitFor({ timeout: 5000 })
      await page.waitForTimeout(200); is(await example.evaluate((el) => el === document.activeElement), 'the new example has no focus')
      await example.fill(`EXAMPLE-${form} moved to 3, same room`); await page.getByLabel('Words you never write').last().fill(`delighted\nWORD-${form}`)
      await page.getByLabel('Words you never write').last().scrollIntoViewIfNeeded() })
    await shot('3-settings-place')
    await check('settings: nothing stands out', fits(page))
    await page.getByRole('button', { name: 'Save changes' }).first().click()
    await check('settings: saved', async () => { for (let i = 0; i < 20; i++) { if (JSON.stringify(settings()).includes(`only lowercase in ${form}`)) return; await pause(500) } throw new Error('not in the configuration') })
    await check('settings: the example and the words are saved as typed', async () => { const at = settings().writing?.scopes?.[`repo:${place}`] ?? {}; is(JSON.stringify([at.examples, at.never]) === JSON.stringify([[`EXAMPLE-${form} moved to 3, same room`], ['delighted', `WORD-${form}`]]), JSON.stringify(at)) })
    await check('settings: the rest of the entry is still there', async () => { const now = Object.keys(settings()); is(kept.every((key) => now.includes(key)), `only ${now}`) })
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
    const dialog = page.getByRole('dialog').filter({ hasText: 'You decide what to send.' })
    await check('window: it opens', dialog.waitFor({ timeout: 10000 }))
    const note = dialog.getByLabel('What do you want to say?'), text = dialog.getByLabel('The text', { exact: true }), press = (label) => dialog.getByRole('button', { name: label, exact: true }).click()
    const becomes = (start, ms = 30000) => page.waitForFunction(([field, wanted]) => [...document.querySelectorAll('textarea')].some((one) => one.id.endsWith(field) && one.value.startsWith(wanted)), ['-text', start], { timeout: ms })
    await check('window: the note has the focus', async () => is(await note.evaluate((el) => el === document.activeElement), 'focus is elsewhere'))
    await check('window: Email is chosen', dialog.getByLabel('Kind of text').filter({ hasText: 'Email' }).waitFor({ timeout: 8000 }))
    await shot('5-window-empty')
    const mine = dialog.getByRole('button', { name: 'In my style', exact: true })
    await note.fill('Good afternoon Ada, I am delighted to say the meeting moves to 3 pm.')
    await check('window: In my style is off and says why', async () => { await dialog.getByText('To use In my style, add your style').waitFor({ timeout: 3000 }); is(await mine.isDisabled(), 'it can be pressed') })
    await shot('5b-window-no-style'); await check('window: it fits with the reason', inside(dialog))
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
    await dialog.getByLabel('Whose settings count').click(); await shot('9-window-places')
    await (phone ? page.locator('label').filter({ hasText: place }) : page.getByRole('option', { name: new RegExp(place) })).first().click(); await press('Generate'); await becomes('Meeting moved to 3 pm').catch(() => {})
    await check('model: got the style of the chosen place and no earlier text', async () => { const asked = prompts().slice(before); is(asked.length === 1, `${asked.length} calls`); is(asked[0].includes(`only lowercase in ${form}`), 'without the style'); is(!asked[0].includes('My own words'), 'with the earlier text') })
    await check('window: In my style is on for this place', async () => is(await mine.isEnabled() && !(await dialog.getByText('To use In my style').count()), 'still off'))
    before = prompts().length; const last = await text.inputValue()
    await mine.click(); await check('window: In my style rewrites the draft', becomes('Ada, meeting moved to 3'))
    await check('model: got the draft, the example and the words, and no rules for an email', async () => { const asked = prompts().slice(before); is(asked.length === 1, `${asked.length} calls`); for (const one of ['The previous draft is a finished text', `EXAMPLE-${form}`, `WORD-${form}`]) is(asked[0].includes(one), `without ${one}`); is(!asked[0].includes('What a good text of this kind is'), 'with the rules of the kind') })
    await shot('9b-window-my-style'); await check('window: it fits with every button', inside(dialog))
    await press('Undo'); await check('window: Undo brings the draft back', async () => { await page.waitForTimeout(300); is((await text.inputValue()) === last, await text.inputValue()) }); await press('Redo')
    await press('Start over'); await note.fill('Good afternoon Ada, I am delighted to say the meeting moves to 3 pm.'); before = prompts().length
    await mine.click(); await check('window: In my style takes a pasted text', becomes('Ada, meeting moved to 3'))
    await check('model: got the pasted text as the finished one', async () => { const asked = prompts().slice(before); is(asked.length === 1 && asked[0].includes('The material is a finished text'), `${asked.length} calls`) })
    await note.fill(NOTE); await press('Generate'); await becomes('Meeting moved to 3 pm').catch(() => {})
    await press('It answers somebody'); await dialog.getByLabel('The text it answers').fill('Can we meet at 2?'); await shot('10-window-answer')
    await check('window: it still fits', inside(dialog))
    await press('Into the chat')
    await check('chat: the text stands in the message box', async () => { await dialog.waitFor({ state: 'detached', timeout: 5000 }); await page.waitForFunction(() => [...document.querySelectorAll('[contenteditable="true"]')].some((one) => one.textContent.includes('Hi Ada')), null, { timeout: 8000 }) })
    await check('chat: nothing was sent', async () => { const all = JSON.stringify(call('session::messages', { session_id })); is(!all.includes('Hi Ada'), 'it was sent') })
    await shot('11-in-the-chat')
    } catch (e) { failed.push(`${form} stopped: ${String(e.message).slice(0, 500)}`); await page.screenshot({ path: `${OUT}/${form}-stopped.png` }).catch(() => {}) }
    await page.context().close()
  }
} catch (e) { failed.push(String(e.message).slice(0, 600)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${Date.now()}.png` }).catch(() => {}) }
await check('places: names and whether a style is there, nothing else', async () => { const got = call('router::writing-places', {}), all = JSON.stringify(got); is(JSON.stringify(Object.keys(got).sort()) === '["has_style","scope_has_style","scopes"]' && !/EXAMPLE|WORD|lowercase/.test(all), all); console.log('       ', all) })
await check('kinds: no example and no word', async () => { const all = JSON.stringify(call('router::kinds', {})); is(!/EXAMPLE-|WORD-/.test(all), all.slice(0, 300)) })
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
