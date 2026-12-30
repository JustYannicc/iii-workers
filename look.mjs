// The message box before and after, in a running console with made-up chats. look.mjs OUT before|after [IDE_PAGE_DIR]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', [OUT, WHICH, IDE] = process.argv.slice(2), after = WHICH === 'after'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const { session_id } = call('session::create', { title: 'Plant a pear tree', kind: 'user', metadata: {} })
for (const [role, text] of [['user', 'Where does a pear tree grow best?'], ['assistant', 'In full sun, in deep soil that drains well. Plant it in autumn.']])
  call('session::append', { session_id, message: { role, timestamp: Date.now(), content: [{ type: 'text', text }], ...(role === 'assistant' ? { stop_reason: 'end_turn', provider: 'openai', model: 'gpt-6-luna' } : {}) } })
const failed = [], errors = new Set(), browser = await chromium.launch()
const step = async (what, f) => { try { const r = await f(); console.log('ok    ', what, r === undefined ? '' : JSON.stringify(r)) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n').slice(0, 2).join(' ').slice(0, 260)) } }
const OUT_OF_BOX = JSON.stringify({ 'judge-provider': false, agent: false, memory: false, permissions: false })
const names = (page) => page.evaluate(() => [...document.querySelectorAll('.composer-shell button')].filter((b) => b.getClientRects().length).map((b) => (b.getAttribute('aria-label') ?? b.innerText).slice(0, 44)))
for (const theme of ['light', 'dark']) for (const [form, size] of [['wide', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
  const phone = form === 'phone', tag = `${WHICH}-${form}-${theme}`
  const context = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })
  if (after && IDE) await context.route(/\/ui\/ide\/(page\.js|styles\.css)/, (r) => { const f = `${IDE}/${/styles/.test(r.request().url()) ? 'styles.css' : 'page.js'}`; return existsSync(f) ? r.fulfill({ contentType: f.endsWith('css') ? 'text/css' : 'text/javascript', body: readFileSync(f) }) : r.continue() })
  const page = await context.newPage(); page.on('pageerror', (e) => errors.add(e.message.slice(0, 200))); page.setDefaultTimeout(25000)
  const press = async (l) => { await (phone ? l.tap() : l.click()); await page.waitForTimeout(600) }
  // The box and what is around it, without the empty page.
  const box = async (name, up = 90, down = 70) => { const b = await page.locator('.composer-shell').first().boundingBox(); const y = Math.max(0, b.y - up); await page.screenshot({ path: `${OUT}/${tag}-${name}.png`, clip: { x: phone ? 0 : Math.max(0, b.x - 40), y, width: phone ? size.width : Math.min(size.width, b.width + 80), height: Math.min(size.height - y, b.height + up + down) } }) }
  const whole = (name) => page.screenshot({ path: `${OUT}/${tag}-${name}.png` })
  const field = page.locator('.composer-editor').first()
  await step(`${tag}: a new chat`, async () => { await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' }); await field.waitFor({ timeout: 180000 }); await page.waitForTimeout(4000); await box('new', 130); await whole('new-whole'); return names(page) })
  await step(`${tag}: a started chat`, async () => { if (phone) await press(page.getByRole('button', { name: /show chats|chats/i }).first()); await press(page.getByRole('button', { name: /^open Plant a pear/ }).first()); await page.waitForTimeout(2500); await box('started'); await whole('started-whole'); return names(page) })
  await step(`${tag}: with words`, async () => { await press(field); await page.keyboard.type('And an apple tree?'); await page.waitForTimeout(600); await box('words'); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Delete') })
  if (after) {
    const plus = page.locator(phone ? '[aria-label="attach files, model and settings"]:visible' : '[data-chat-options-trigger]:visible').first(), popup = page.locator('[role="dialog"]:visible').first()
    await step(`${tag}: behind the plus`, async () => { await press(plus); await whole('plus'); return (await popup.innerText()).split('\n').filter(Boolean) })
    await step(`${tag}: edit buttons`, async () => { await press(popup.getByRole('button', { name: 'Edit buttons' })); await whole('edit'); const r = (await popup.innerText()).split('\n').filter(Boolean); await page.keyboard.press('Escape'); await page.waitForTimeout(500); await page.keyboard.press('Escape'); return r })
    if (!phone) await step(`${tag}: a right click`, async () => { await page.locator('.composer-desktop-toolbar').first().click({ button: 'right', position: { x: 300, y: 12 } }); await page.waitForTimeout(500); const r = (await popup.innerText()).split('\n').filter(Boolean).length; await page.keyboard.press('Escape'); return r })
    await step(`${tag}: calm`, async () => { await page.evaluate((v) => { localStorage.setItem('iii-message-bar', v); localStorage.setItem('iii-message-bar-unsaved', v) }, OUT_OF_BOX); await page.reload({ waitUntil: 'domcontentloaded' }); await field.waitFor(); await page.waitForTimeout(3500); await box('calm'); return names(page) })
    await step(`${tag}: the folder's menu`, async () => { await page.evaluate(() => { localStorage.removeItem('iii-message-bar'); localStorage.removeItem('iii-message-bar-unsaved') }); if (phone) await press(page.getByRole('button', { name: /show chats|chats/i }).first()); await press(page.getByRole('button', { name: /^new chat/i }).first()); await page.waitForTimeout(2500); await press(page.getByRole('button', { name: /^select folder/ }).first()); await page.waitForTimeout(1500); await whole('folder'); return (await popup.innerText()).split('\n').filter(Boolean).slice(-4) })
    if (!phone) await step(`${tag}: Settings`, async () => { await page.goto(`${U}#/configuration`); await page.reload(); const r = page.locator('#settings-general-message-bar'); await r.waitFor({ timeout: 60000 }); await r.evaluate((el) => el.scrollIntoView({ block: 'center' })); await page.waitForTimeout(700); await whole('settings') })
  }
  await context.close()
}
console.log('page errors:', [...errors].join(' | ') || 'none'); console.log(failed.length ? `FAILED: ${failed.join(' ; ')}` : 'all as it should be'); await browser.close(); process.exit(failed.length ? 1 : 0)
