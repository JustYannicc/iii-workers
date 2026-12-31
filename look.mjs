// Links to a chat and to a message of it, in a running console with made-up chats:
// in the main window, between two chats' own windows, and from the place of a chat that is away.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const said = (at) => `Note ${at} says that the weather was calm.`
const T = 1_760_000_000_000
const make = (title, texts) => {
  const { session_id } = call('session::create', { title, kind: 'user' })
  const { entry_ids } = call('session::append-many', { session_id, messages: texts.map((text, at) => ({ role: 'user', content: [{ type: 'text', text }], timestamp: T + at * 60_000 })) })
  return { id: session_id, entries: entry_ids }
}
const notes = make('Lighthouse notes', Array.from({ length: 240 }, (_, at) => said(at)))
const to = (at) => `${U}#/chat/${notes.id}${at === undefined ? '' : `?message=${notes.entries[at]}`}`
const storm = make('Storm plan', [`The notes are in ${to()} and the storm is at ${to(30)} there.`])
make('Harbour tour', [`The calm day is at ${to(60)} I think.`])

const failed = [], noise = new Set()
const check = async (what, wait) => { try { const no = await wait; if (no === false) throw new Error('no'); console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' })
const listen = (page) => { page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`)); page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 160))) }
context.on('page', listen)
const chat = (page, { id }) => page.locator(`[data-chat-session-id="${id}"]`)
const note = (page, at) => chat(page, notes).getByText(said(at), { exact: true })
const inMiddle = async (page, at) => {
  for (let i = 0; i < 60; i += 1) {
    const box = await note(page, at).boundingBox({ timeout: 300 }).catch(() => null)
    if (box && box.y > 120 && box.y < 620) { await page.waitForTimeout(900); const after = await note(page, at).boundingBox(); if (after && Math.abs(after.y - box.y) < 60) return true }
    await page.waitForTimeout(250)
  }
  return false
}
const chips = (page) => page.locator('[data-worker-mention="session"]')
const row = (page, name) => page.getByRole('button', { name: `open ${name}`, exact: true })
const ownWindow = async (page, name) => {
  await row(page, name).click()
  await page.getByRole('heading', { name }).first().waitFor({ timeout: 20000 })
  await row(page, name).hover()
  await page.getByRole('button', { name: `more actions for ${name}` }).click()
  const popup = page.waitForEvent('popup', { timeout: 20000 })
  await page.getByRole('menuitem', { name: /Open in its own window/ }).click()
  return popup
}
try {
  const main = await context.newPage()
  await main.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
  await check('the page opens with the chats', row(main, 'Storm plan').waitFor({ timeout: 180000 }))
  await row(main, 'Storm plan').click()
  await check('both addresses are drawn as the chat', chips(main).nth(1).waitFor({ timeout: 20000 }))
  await main.screenshot({ path: `${OUT}/chips.png` })
  await chips(main).nth(1).click()
  await check('main window: the link goes to message 30 of 240', inMiddle(main, 30))
  await main.screenshot({ path: `${OUT}/landed.png` })

  const notesWindow = await ownWindow(main, 'Lighthouse notes')
  await check('the notes have their own window', chat(notesWindow, notes).waitFor({ timeout: 60000 }))
  await check('it opens at its end', note(notesWindow, 239).waitFor({ timeout: 20000 }))
  const stormWindow = await ownWindow(main, 'Storm plan')
  await check('so has the plan', chips(stormWindow).nth(1).waitFor({ timeout: 60000 }))
  const pages = context.pages().length
  await chips(stormWindow).nth(1).click()
  await check("from one window to the other: message 30, in the notes' own window", inMiddle(notesWindow, 30))
  await notesWindow.screenshot({ path: `${OUT}/own-window.png` })
  await check('no further window opened', Promise.resolve(context.pages().length === pages))
  await check('its address is the chat alone again', notesWindow.waitForFunction(() => !window.location.hash.includes('message='), null, { timeout: 5000 }))

  await chat(notesWindow, notes).getByRole('button', { name: 'jump to latest message' }).click()
  await note(notesWindow, 239).waitFor({ timeout: 10000 }); await notesWindow.waitForTimeout(1200)
  await chips(stormWindow).nth(0).click(); await notesWindow.waitForTimeout(3000)
  await check('a link to the chat alone afterwards stays at its end', note(notesWindow, 239).isVisible())

  await row(main, 'Harbour tour').click()
  await chips(main).first().waitFor({ timeout: 20000 }); await chips(main).first().click()
  await check('main window: the place of the notes says where they are', main.getByText('This chat is in its own window').waitFor({ timeout: 10000 }))
  await main.screenshot({ path: `${OUT}/away.png` })
  await main.getByRole('button', { name: 'Show window' }).click()
  await check('"Show window" goes to message 60 there', inMiddle(notesWindow, 60))

  await notesWindow.evaluate(() => { window.location.hash = `${window.location.hash.split('?')[0]}?message=e_gone` })
  await check('a message that is gone: it says so', notesWindow.getByText("That message isn't in this chat").waitFor({ timeout: 15000 }))
  await notesWindow.screenshot({ path: `${OUT}/gone.png` })
} catch (e) { failed.push(String(e.message).slice(0, 400)); let n = 0; for (const p of context.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${n++}.png` }).catch(() => {}) }
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
