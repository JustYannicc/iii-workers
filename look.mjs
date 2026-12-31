// The choice in Settings, and each list, in a running console with made-up chats.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2], LISTS_WORKER = process.argv[3]
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const start = () => spawn('node', [LISTS_WORKER], { env: { ...process.env, III_URL: E, III_ENGINE_WS_URL: E }, stdio: 'ignore' })
let worker = start()
process.on('exit', () => worker.kill('SIGINT'))
const SAMPLE = [
  ['Refund in the right currency', 'done', 'awaiting answer', 'shop'], ['Say when a parcel is late', 'working', 'running functions', 'shop'],
  ['Move the pictures to storage', 'working', 'waiting for claude-opus-5-6', 'harbor'], ['Import fails on empty lines', 'error', 'the file could not be read', 'harbor'],
  ['Release notes for 2.4', 'idle', null, 'harbor'], ['Faster search in the catalogue', 'idle', null, 'shop'], ['Colours for the winter sale', 'done', 'stopped', 'shop'],
  ['Which fonts do we pay for?', 'idle', null, 'garden'], ['Plan the harbour tour', 'idle', null, 'garden'], ['Clean up old branches', 'idle', null, 'harbor'],
]
for (const [title, status, reason, folder] of [...SAMPLE].reverse()) {
  const { session_id } = call('session::create', { title, kind: 'user', metadata: { cwd: `/work/${folder}`, working_dir: `/work/${folder}` } })
  call('session::append', { session_id, message: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: title }] } })
  if (status !== 'idle') call('session::set-status', { session_id, status, ...(reason ? { reason } : {}) })
}
const failed = [], noise = new Set()
const check = async (what, wait) => { try { await wait; console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const browser = await chromium.launch()
const open = async (size, theme, phone = false) => {
  const context = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })
  const page = await context.newPage()
  page.on('pageerror', (e) => { failed.push(`page error ${e.message.slice(0, 200)}`) })
  page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 160)))
  return page
}
const row = (page) => page.getByRole('button', { name: /^open Refund/ }).first()
const drawn = (page) => page.locator('[data-iii-ui="chat-lists"]').first()
const desktop = { width: 1280, height: 800 }
// As a person does, in Settings: a worker's list needs this browser's own yes.
const choose = async (page, title) => { await page.goto(`${U}#/configuration`); const pick = page.getByRole('combobox', { name: 'Chat list' }); await pick.waitFor({ timeout: 60000 }); await pick.click(); await page.getByRole('option', { name: title }).click(); await page.waitForTimeout(500); await page.goto(U) }
try {
  const warm = await open(desktop, 'dark'); await warm.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
  await check('the page opens with the chats', row(warm).waitFor({ timeout: 180000 })); await warm.context().close()
  for (const theme of ['light', 'dark']) {
    const page = await open(desktop, theme)
    await page.goto(`${U}#/configuration`, { waitUntil: 'domcontentloaded' })
    const pick = page.getByRole('combobox', { name: 'Chat list' }), set = page.locator('#settings-general-chat-list')
    await check(`${theme}: Settings has the row "Chat list"`, set.waitFor({ timeout: 60000 }))
    await set.evaluate((el) => el.scrollIntoView({ block: 'center' })); await page.waitForTimeout(500)
    await page.screenshot({ path: `${OUT}/settings-${theme}.png` })
    await pick.click(); await page.waitForTimeout(400)
    await page.screenshot({ path: `${OUT}/settings-open-${theme}.png` })
    for (const option of await page.getByRole('option').all()) await check(`${theme}: "${(await option.innerText()).trim()}" stands there whole`, option.evaluate((el) => { const menu = el.closest('[data-slot="select-content"]') ?? el.parentElement; if (menu.scrollWidth > menu.clientWidth || el.scrollWidth > el.clientWidth) throw new Error(`cut off: ${menu.scrollWidth} in ${menu.clientWidth}`) }))
    await page.getByRole('option', { name: /By what they do/ }).click()
    await check(`${theme}: the row says what was chosen`, set.getByText(/Group chats by status/).waitFor({ timeout: 8000 }))
    await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/settings-chosen-${theme}.png` })
    await page.goto(U); await page.reload()
    await check(`${theme}: the chosen list is drawn after a reload`, drawn(page).waitFor({ timeout: 40000 }))
    await page.context().close()
  }
  const LISTS = [['built-in', 'As it is now'], ['chat-lists/focus', 'By what they do'], ['chat-lists/titles', 'Only titles']]
  for (const [form, size, theme] of [['desktop', desktop, 'dark'], ['desktop', desktop, 'light'], ['phone', { width: 390, height: 844 }, 'dark']]) {
    const phone = form === 'phone', page = await open(size, theme, phone)
    await page.goto(U, { waitUntil: 'domcontentloaded' })
    if (phone) await page.getByRole('button', { name: /chats|back/i }).first().click({ timeout: 60000 }).catch(() => {})
    for (const [key, title] of LISTS) {
      await choose(page, key === 'built-in' ? "The ADE's own" : new RegExp(title))
      if (phone) await page.getByRole('button', { name: /chats|back/i }).first().click({ timeout: 10000 }).catch(() => {})
      if (key !== 'built-in') await check(`${form} ${theme}: "${title}" is drawn by the worker`, drawn(page).waitFor({ timeout: 30000 }))
      await check(`${form} ${theme}: "${title}" shows the chats`, row(page).waitFor({ timeout: 30000 }))
      if (key !== 'built-in') { const high = await row(page).evaluate((el) => Math.round(el.closest('.conversation-tree').getBoundingClientRect().height)); await check(`${form} ${theme}: "${title}" has rows of ${key.endsWith('titles') ? 'one line' : 'two lines'} (${high} px)`, (async () => { if (key.endsWith('titles') ? high > (phone ? 52 : 40) : high < 46) throw new Error(`${high} px`) })()) }
      console.log('       headings:', (await page.locator('[data-iii-ui="chat-lists"] h2').allInnerTexts()).join(', ') || 'none')
      await page.mouse.move(size.width - 5, size.height - 5); await page.waitForTimeout(700)
      await page.screenshot({ path: `${OUT}/${form}-${theme}-${key.split('/').pop()}.png` })
      if (key !== 'chat-lists/focus') continue
      // Folding: the number stays, a folded one that needs the person says so, and it is folded after a reload.
      const heading = (name) => page.locator('[data-iii-ui="chat-lists"] h2').filter({ hasText: name }).getByRole('button')
      for (const name of ['Needs you', 'Working', 'Earlier']) await heading(name).click()
      await check(`${form} ${theme}: folded away`, row(page).waitFor({ state: 'detached', timeout: 5000 }))
      await check(`${form} ${theme}: "Needs you" says so while folded`, page.getByRole('img', { name: '1 needs you' }).waitFor({ timeout: 5000 }))
      console.log('       folded:', (await page.locator('[data-iii-ui="chat-lists"] h2').allInnerTexts()).join(', ').replaceAll('\n', ' '))
      await page.mouse.move(size.width - 5, size.height - 5); await page.waitForTimeout(500)
      await page.screenshot({ path: `${OUT}/${form}-${theme}-folded.png` })
      await page.reload(); if (phone) await page.getByRole('button', { name: /chats|back/i }).first().click({ timeout: 60000 }).catch(() => {})
      await drawn(page).waitFor({ timeout: 60000 })
      if (await heading('Working').getAttribute('aria-expanded') !== 'false') failed.push(`${form} ${theme}: not folded after a reload`)
      for (const name of ['Needs you', 'Working', 'Earlier']) await heading(name).click()
      await check(`${form} ${theme}: open again`, row(page).waitFor({ timeout: 5000 }))
    }
    const SHOWN = [LISTS[0], LISTS[1], ['folded', 'By what they do, three folded'], LISTS[2]]
    const wide = phone ? 390 : 420, strip = await page.context().newPage()
    await strip.setViewportSize({ width: SHOWN.length * (wide + 24) + 24, height: size.height + 64 })
    const pic = (k) => `data:image/png;base64,${readFileSync(`${OUT}/${form}-${theme}-${k.split('/').pop()}.png`).toString('base64')}`
    await strip.setContent(`<body style="margin:0;padding:16px 24px;display:flex;gap:24px;background:${theme === 'dark' ? '#1b1b1b;color:#eee' : '#e9e9e9;color:#222'};font:600 16px system-ui">${SHOWN.map(([k, t]) => `<div style="width:${wide}px"><div style="margin-bottom:10px">${t}</div><div style="width:${wide}px;height:${size.height}px;overflow:hidden;border-radius:10px"><img src="${pic(k)}" style="width:${size.width}px"></div></div>`).join('')}</body>`)
    await strip.screenshot({ path: `${OUT}/all-three-${form}-${theme}.png` }); await page.context().close()
  }
  const page = await open(desktop, 'dark'), own = page.locator('.conversation-list-scroll').first()
  await choose(page, /By what they do/)
  await check('the chosen list is there', drawn(page).waitFor({ timeout: 40000 }))
  await row(page).click(); await check('a row opens its chat', page.getByRole('heading', { name: 'Refund in the right currency' }).first().waitFor({ timeout: 15000 }))
  await page.keyboard.press('Alt+Shift+L'); await check('the key: the own list', own.waitFor({ timeout: 8000 }))
  await page.keyboard.press('Alt+Shift+L'); await check('the key again: the chosen list', drawn(page).waitFor({ timeout: 8000 }))
  worker.kill('SIGINT')
  await check('worker stopped: a line says so', page.getByText("isn't running").first().waitFor({ timeout: 40000 }))
  await check('worker stopped: the own list stands there', own.waitFor({ timeout: 8000 }))
  await page.screenshot({ path: `${OUT}/worker-gone.png` })
  worker = start(); await check('worker back: its list is back', drawn(page).waitFor({ timeout: 40000 }))
} catch (e) { failed.push(String(e.message).slice(0, 400)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${Date.now()}.png` }).catch(() => {}) }
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
