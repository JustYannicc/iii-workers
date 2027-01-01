// How messages are drawn, in a running console with made-up chats: three looks of the console's and three of a worker.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2], ENTRY = 'console-chat-message'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }) || 'null')
// The released ADE worker doesn't have the entries yet: the same ones as parts.rs makes of parts.json.
for (const [id, name] of [[ENTRY, 'Messages'], ['console-chat-list', 'Chat list'], ['console-chat-layout', 'Chat layout']]) call('configuration::ensure', { id, name, description: 'Which look is drawn', initial_value: null, metadata: { iii_console: 'part' }, schema: { type: ['string', 'null'], pattern: '^(saved:[a-z0-9]|(ade:|[^\\s/:]+/)[a-z])[a-z0-9-]*$', maxLength: 200, default: null } })
const start = () => spawn('node', ['worker.mjs'], { env: { ...process.env, III_URL: E }, stdio: 'ignore' })
let worker = start(); process.on('exit', () => worker.kill('SIGINT'))
const said = (role, text, at) => ({ role, timestamp: at, content: [{ type: 'text', text }], ...(role === 'assistant' ? { stop_reason: 'end', model: 'gpt-6.3-astra', provider: 'openai' } : {}) })
const TITLE = 'How the harbour works', TALK = [
  ['user', 'How many cranes does the harbour have, and which one is **out of order**?'],
  ['assistant', 'It has three cranes.\n\n| Crane | Where | State |\n|---|---|---|\n| Red | North quay | works |\n| Blue | South quay | works |\n| Green | East quay | out of order |\n\nThe chart shows the last week: ![load per crane](https://pictures.invalid/chart.png)'],
  ['user', 'Write me the check that finds it.'],
  ['assistant', 'This one looks at each crane once:\n\n```ts\nconst broken = cranes.filter((crane) => crane.state !== "works" && crane.lastRun < Date.now() - 86_400_000)\nconsole.log(broken.map((crane) => crane.name).join(", "))\n```\n\n1. It reads the state.\n2. It leaves out those that ran today.'],
  ['user', 'Thanks'], ['assistant', 'Gladly.'],
]
const { session_id } = call('session::create', { title: TITLE, kind: 'user', metadata: {} })
TALK.forEach(([role, text], i) => call('session::append', { session_id, message: said(role, text, Date.now() - (TALK.length - i) * 60000) }))
const failed = []
const is = (what, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', what, more); if (!ok) failed.push(what) }
const gone = async (what, wait) => { try { await wait; is(what, true) } catch (e) { is(what, false, String(e.message).split('\n')[0]) } }
const browser = await chromium.launch()
const WORDS = ['How many cranes does the harbour have', 'It has three cranes.', 'Write me the check that finds it.', 'This one looks at each crane once', 'Thanks', 'Gladly.']
try {
  for (const [name, viewport, phone] of [['phone', { width: 360, height: 740 }, true], ['desktop', { width: 1280, height: 900 }, false]]) {
    call('configuration::set', { id: ENTRY, value: 'ade:bubble' })
    const page = await (await browser.newContext({ viewport, colorScheme: phone ? 'dark' : 'light', deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })).newPage(); page.setDefaultTimeout(20000)
    page.on('pageerror', (e) => failed.push(`page error ${name}: ${e.message.slice(0, 160)}`))
    await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
    const row = page.getByRole('button', { name: new RegExp(`^open ${TITLE}`) }).first()
    await row.waitFor({ timeout: phone ? 60000 : 180000 }).catch(() => page.getByRole('button', { name: /chats|back/i }).first().click().catch(() => {}))
    await row.click(); await page.getByText('Gladly.').first().waitFor(); await page.waitForTimeout(1500)
    if (phone) is('phone: the list is not on the page', await page.locator('.conversation-list-scroll').count() === 0)
    const asks = page.getByText('Another device or program chose As cards'), note = page.locator('[role="status"]', { has: asks })
    call('configuration::set', { id: ENTRY, value: 'look-try/cards' })
    await gone(`${name}: with a chat open it asks`, asks.waitFor())
    is(`${name}: and draws its own until then`, await page.locator('[data-card]').count() === 0 && await page.locator('.chat-user-bubble').count() === 3)
    const at = await note.boundingBox(), box = await page.locator('[contenteditable="true"]').first().boundingBox()
    is(`${name}: the note is whole on the screen`, at.x >= 0 && at.x + at.width <= viewport.width && at.y >= 0 && at.y + at.height <= viewport.height, JSON.stringify(at))
    is(`${name}: and covers neither header nor message box`, at.y + at.height <= box.y && await page.evaluate(({ x, y }) => { const top = document.elementFromPoint(x, y); return !top?.closest('[role="status"]') }, { x: at.x + 20, y: 60 }))
    await page.waitForTimeout(800); await page.screenshot({ path: `${OUT}/asks-${name}.png` })
    await page.getByRole('button', { name: 'Use it' }).click()
    await gone(`${name}: after "Use it" the look is drawn`, page.locator('[data-card]').nth(5).waitFor()); is(`${name}: the question is gone`, await asks.count() === 0)
    await page.screenshot({ path: `${OUT}/used-${name}.png` })
    // From one worker's look to another one: never the first one's under the second one's name.
    call('configuration::set', { id: ENTRY, value: 'ade:letter' }); await gone(`${name}: a look of the console's own needs no question`, page.locator('.message-frame-look').nth(5).waitFor()); is(`${name}: none was asked`, await asks.count() === 0)
    await page.context().close()
  }
  for (const [name, viewport, theme, phone] of [['1280', { width: 1280, height: 900 }, 'dark', false], ['1280-light', { width: 1280, height: 900 }, 'light', false], ['700', { width: 700, height: 900 }, 'dark', false], ['360', { width: 360, height: 740 }, 'dark', true]]) {
    const page = await (await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })).newPage(); page.setDefaultTimeout(20000)
    page.on('pageerror', (e) => failed.push(`page error ${name}: ${e.message.slice(0, 160)}`))
    call('configuration::set', { id: ENTRY, value: 'ade:bubble' })
    await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
    const row = page.getByRole('button', { name: new RegExp(`^open ${TITLE}`) }).first()
    await row.waitFor({ timeout: phone || name === '700' ? 15000 : 180000 }).catch(() => page.getByRole('button', { name: /chats|back/i }).first().click().catch(() => {}))
    await row.click(); await page.getByText('Gladly.').first().waitFor()
    const list = page.locator('[data-message-list]').first()
    const choose = async (key) => { call('configuration::set', { id: ENTRY, value: key }); await page.waitForFunction((k) => JSON.parse(localStorage.getItem('iii-part:console-chat-message') ?? '{}').choice === k, key); await page.waitForTimeout(500) }
    for (const key of ['ade:bubble', 'ade:letter', 'ade:close']) {
      const at = `${key} ${name}:`; await choose(key)
      const text = await list.innerText()
      is(`${at} every message is there once`, WORDS.every((w) => text.split(w).length === 2), WORDS.filter((w) => text.split(w).length !== 2).join(' | '))
      is(`${at} nothing is wider than the conversation`, await list.evaluate((el) => el.scrollWidth <= el.clientWidth))
      const frames = await page.locator('.message-frame').count()
      if (key === 'ade:bubble') is(`${at} drawn as before`, frames === 0 && await page.locator('.chat-user-bubble').count() === 3)
      else {
        is(`${at} all six in the look`, frames === 6)
        const authors = (await page.locator('.message-frame-author').allInnerTexts()).map((a) => a.split('\n')[0])
        is(`${at} who wrote it stands at each`, authors.filter((a) => a === 'You').length === 3 && authors.every(Boolean), authors.join(', '))
        const held = page.getByRole('button', { name: /^Show picture/ }).first()
        is(`${at} the picture's button stands outside the look`, await held.evaluate((el) => !el.closest('.message-frame-look') && !!el.closest('.message-frame-held')))
      }
      await list.evaluate((el) => { el.scrollTop = 0 }); await page.waitForTimeout(300); await page.screenshot({ path: `${OUT}/${key.slice(4)}-${name}-top.png` })
      await list.evaluate((el) => { el.scrollTop = el.scrollHeight }); await page.waitForTimeout(300); await page.screenshot({ path: `${OUT}/${key.slice(4)}-${name}-end.png` })
    }
    // Halfway up, what is read has to stay where it is, whichever look comes after which.
    for (const key of ['ade:letter', 'ade:close', 'ade:letter', 'ade:bubble']) {
      await list.hover().catch(() => {}); await page.mouse.wheel(0, -200).catch(() => {}); await page.waitForTimeout(400)
      await list.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) }); await page.waitForTimeout(500)
      const top = () => list.evaluate((el) => { const edge = el.getBoundingClientRect().top; for (const r of el.querySelectorAll('[data-message-row]')) { const b = r.getBoundingClientRect(); if (b.bottom > edge) return [r.dataset.messageRow, Math.round(b.top - edge)] } })
      const before = await top(); await choose(key); const after = await top()
      is(`${name}: to ${key}, the message at the top edge stays`, before[0] === after[0] && Math.abs(before[1] - after[1]) <= 2, `${before} -> ${after}`)
    }
    await page.context().close()
  }
  // Each look in a wide window, the chat alone.
  { const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'dark', deviceScaleFactor: 2 })).newPage(); page.setDefaultTimeout(20000)
    await page.goto(U, { waitUntil: 'domcontentloaded' }); await page.getByRole('button', { name: new RegExp(`^open ${TITLE}`) }).first().click(); await page.getByText('Gladly.').first().waitFor(); await page.getByRole('button', { name: 'close panel' }).last().click()
    for (const key of ['ade:bubble', 'ade:letter', 'ade:close']) { call('configuration::set', { id: ENTRY, value: key }); await page.waitForTimeout(1200); await page.locator('[data-message-list]').first().evaluate((el) => { el.scrollTop = 0 }); await page.mouse.move(1595, 995); await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/wide-${key.slice(4)}.png` })
      if (key !== 'ade:bubble') is(`${key} wide: who wrote it, and with what, stays off the words`, await page.locator('.message-frame-author').evaluateAll((all) => all.every((author) => { const words = author.parentElement.querySelector('.message-frame-main').getBoundingClientRect(); return [...author.querySelectorAll('*')].every((el) => { const r = el.getBoundingClientRect(); return r.width <= 1 || r.right <= words.left + 1 || r.bottom <= words.top + 5 }) })))
      if (key === 'ade:close') is('ade:close wide: a table has the whole width', await page.locator('.message-close-words').nth(1).evaluate((el) => el.getBoundingClientRect().width >= el.closest('.message-frame-main').getBoundingClientRect().width - 10)) }
    await page.context().close() }
  // A worker's look, chosen in Settings as a person does.
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', deviceScaleFactor: 2 })).newPage(); page.setDefaultTimeout(20000)
  const pick = async (option) => { await page.goto(`${U}#/configuration`); const box = page.getByRole('combobox', { name: 'Messages', exact: true }); await box.waitFor({ timeout: 60000 }); await box.click(); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/settings.png` }); await page.getByRole('option', { name: option }).click(); await page.waitForTimeout(800); await page.goto(U); await page.getByRole('button', { name: new RegExp(`^open ${TITLE}`) }).first().click() }
  await pick(/As cards/)
  await gone("the worker's look is drawn", page.locator('[data-card]').nth(5).waitFor())
  const authors = (await page.locator('.message-frame-author').allInnerTexts()).map((a) => a.split('\n')[0])
  is('the console draws who wrote it', authors.filter((a) => a === 'You').length === 3, authors.join(', '))
  is('what the look leaves out stands below it', await page.locator('.message-frame-rest').getByRole('button', { name: 'Copy reply' }).count() === 3)
  await page.screenshot({ path: `${OUT}/worker-cards.png` })
  const strip = page.getByRole('button', { name: /^Show picture/ }).first()
  is("with the worker's look, too, the picture's button stands outside it", await strip.evaluate((el) => !el.closest('.message-frame-look') && !el.closest('[data-iii-ui]') && !!el.closest('.message-frame-held')))
  is("with the worker's look, too, who wrote it stands outside it", await page.locator('.message-frame-author').evaluateAll((all) => all.length === 6 && all.every((el) => !el.closest('.message-frame-look') && !el.closest('[data-iii-ui]') && el.getBoundingClientRect().width > 0)))
  is("the worker's look has a clipped box", await page.locator('.message-frame-look').evaluateAll((all) => all.length === 6 && all.every((el) => getComputedStyle(el).contain.includes('paint'))))
  await strip.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/worker-cards-picture.png` })
  await page.locator('[data-message-list]').first().evaluate((el) => { el.scrollTop = 0 }); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/worker-cards-top.png` })
  // A new answer, written while the look is there.
  const box = page.locator('[contenteditable="true"]').first(); await box.click(); await page.keyboard.insertText('slow please'); await page.keyboard.press('Enter')
  await gone('an answer being written goes through the look', page.locator('[data-card="agent"]').getByText('This is the made-up').waitFor({ timeout: 60000 }))
  await page.screenshot({ path: `${OUT}/worker-writing.png` })
  await gone('and is whole at the end', page.locator('[data-card="agent"]').getByText('one of them is red.').waitFor({ timeout: 90000 }))
  worker.kill('SIGINT')
  await gone('the worker stops: a line says so', page.locator('.message-frame-why').getByText("isn't running").waitFor({ timeout: 40000 }))
  is('and the bubbles are back', await page.locator('.chat-user-bubble').count() === 4 && await page.locator('.message-frame').count() === 0)
  await page.screenshot({ path: `${OUT}/worker-gone.png` })
  worker = start(); await gone('the worker is back, and so is its look', page.locator('[data-card]').first().waitFor({ timeout: 40000 }))
  // What a piece opens elsewhere on the page keeps the console's styles.
  await page.locator('[data-card="agent"], .message-frame-rest').getByRole('button', { name: 'More reply actions' }).first().click(); const menu = page.getByRole('menu').first(); await menu.waitFor()
  is("a reply's menu stands outside the worker's styles", await menu.evaluate((el) => !el.closest('[data-iii-ui]'))); await page.keyboard.press('Escape')
  await pick(/Hides the words/)
  await gone('a look that hides the words gives the whole chat back', page.locator('.message-frame-why').getByText('Hides the words stopped working.').waitFor({ timeout: 30000 }))
  is('and the bubbles are back', await page.locator('.message-frame').count() === 0 && await page.locator('.chat-user-bubble').count() === 4)
  await pick(/Broken/)
  await gone('a look that breaks gives the whole chat back', page.locator('.message-frame-why').getByText('Broken stopped working.').waitFor({ timeout: 30000 }))
  is('and no message is left in it', await page.locator('.message-frame').count() === 0 && await page.locator('.chat-user-bubble').count() === 4)
  await page.screenshot({ path: `${OUT}/worker-broken.png` })
} catch (e) { failed.push(String(e.message).slice(0, 400)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${Date.now()}.png` }).catch(() => {}) }
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
