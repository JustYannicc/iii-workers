// usage: node look.mjs return|back [webkit], WEB=<checkout>/ade/web to build from elsewhere   One page built from the worktree, no engine, nothing leaves the machine.
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const which = process.argv[2]
const here = import.meta.dirname
const web = process.env.WEB ?? `${here}/../${which === 'both' ? 'ours' : which}/ade/web`
const engine = process.argv[3] ?? 'chromium'
// `noios`: the same WebKit, but nothing on the page may take it for an iPhone (the list's library has a path of its own there).
const noios = process.argv[4] === 'noios'
const req = createRequire(`${web}/package.json`)
const load = async (name) => import(pathToFileURL(req.resolve(name)).href)
const { build } = await load('vite')
const react = (await load('@vitejs/plugin-react')).default
const tailwind = (await load('@tailwindcss/vite')).default
const pw = await load('@playwright/test')
const { devices, ...browsers } = pw.default ?? pw
const out = `${here}/out`
mkdirSync(out, { recursive: true })
const entry = `${web}/e2e/zz-look.tsx`
// iii's released console has only the one message box.
const onlyClassic = ['both', 'tail', 'back-to-end'].includes(which) && !existsSync(`${web}/src/components/chat/composer/tiptap`)
copyFileSync(`${here}/${onlyClassic ? 'both-release' : which === 'tail' || which === 'back-to-end' ? 'both' : which}.tsx`, entry)
const files = new Map()
let head = ''
try {
  const result = await build({ configFile: false, root: web, base: './', publicDir: false, logLevel: 'error', plugins: [react(), tailwind()],
    resolve: { alias: { '@': `${web}/src` }, dedupe: ['react', 'react-dom'] }, build: { write: false, minify: false, rollupOptions: { input: entry } } })
  for (const f of result.output) {
    files.set(`/${f.fileName}`, f.type === 'chunk' ? f.code : f.source)
    if (f.type === 'chunk' && f.isEntry) head += `<script type="module" src="./${f.fileName}"></script>`
    else if (f.fileName.endsWith('.css')) head += `<link rel="stylesheet" href="./${f.fileName}">`
  }
} finally { rmSync(entry) }
files.set('/', `<!doctype html><html data-theme="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">${head}</head><body class="bg-bg text-ink font-sans"><div id="root"></div></body></html>`)
const types = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }
let bad = 0
const check = (name, ok, got) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${JSON.stringify(got)})`}`) }
const browser = await browsers[engine].launch()
const phone = devices['Pixel 7']
async function page({ keyboard, query = '', ...device }) {
  if (noios) device.userAgent = 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
  const options = { keyboard }
  const context = await browser.newContext(device)
  const p = await context.newPage()
  p.on('pageerror', (e) => check(`no page error: ${e.message}`, false))
  await p.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    const body = files.get(path)
    return body === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: types[path.split('.').pop()] ?? 'text/html', body: typeof body === 'string' ? body : Buffer.from(body) })
  })
  // No browser on a runner has an on-screen keyboard: say that it covers 336 pixels, as iOS does.
  if (options.keyboard) await p.addInitScript(() => {
    const real = window.visualViewport
    Object.defineProperty(window, 'visualViewport', { value: new Proxy(real, { get: (t, k) => k === 'height' ? t.height - (window.kbd ?? 336) : typeof t[k] === 'function' ? t[k].bind(t) : t[k] }) })
  })
  if (noios) await p.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Linux aarch64' }))
  await p.addInitScript(() => {
    window.watchers = []
    const Real = window.CloseWatcher
    if (Real) window.CloseWatcher = class extends Real {
      constructor() { super(); window.watchers.push(this) }
      destroy() { super.destroy(); window.watchers = window.watchers.filter((w) => w !== this) }
    }
  })
  await p.goto(`http://ade.test/${query}`)
  return p
}
if (which === 'back-to-end') {
  // Readers who are back at the end are followed again: wheel, keys, finger, a nudge, the button. `messages` grow by hand.
  const p = await page(devices['Desktop Chrome'])
  const list = p.locator('[data-message-list]')
  await list.locator('[data-message-row]').first().waitFor()
  await p.waitForTimeout(500)
  const state = async () => { await p.waitForTimeout(400); return list.getAttribute('data-tail-scroll') }
  await list.hover()
  await p.mouse.wheel(0, -300); check('wheel up pauses', (await state()) === 'paused', await state())
  await p.mouse.wheel(0, 2000); check('wheel down to the end follows', (await state()) === 'following', await state())
  await p.mouse.wheel(0, -1); await p.mouse.wheel(0, 1); check('a nudge up and back follows', (await state()) === 'following', await state())
  await list.focus(); await p.keyboard.press('PageUp'); check('Page Up pauses', (await state()) === 'paused', await state())
  await p.keyboard.press('End'); check('End follows', (await state()) === 'following', await state())
} else if (which === 'tail') {
  // The short pull at the end of a chat, many times: the list must not follow again once the keyboard has gone.
  const webkit = engine === 'webkit'
  let followed = 0
  for (let n = 0; n < 12; n++) {
    const p = await page({ ...(webkit ? { ...devices['iPhone 15'], keyboard: true } : phone) })
    const full = p.viewportSize()
    const size = async (on) => webkit
      ? p.evaluate((kbd) => { window.kbd = kbd; window.visualViewport.dispatchEvent(new Event('resize')) }, on ? 336 : 0)
      : p.setViewportSize({ width: full.width, height: full.height - (on ? 300 : 0) })
    const list = p.locator('[data-message-list]')
    const box = p.locator('[contenteditable=true]').last()
    await list.locator('[data-message-row]').first().waitFor()
    await size(false)
    await p.waitForTimeout(n % 2 ? 400 : 60)
    await box.tap()
    await size(true)
    await p.waitForTimeout(n % 3 ? 400 : 60)
    await list.evaluate((e) => {
      window.trace = []
      const note = (why) => window.trace.push(`${why} ${Math.round(e.scrollTop)}/${e.scrollHeight - e.clientHeight} h${e.clientHeight} ${e.dataset.tailScroll[0]}`)
      e.addEventListener('scroll', () => requestAnimationFrame(() => note('s')))
      new MutationObserver(() => note('STATE')).observe(e, { attributeFilter: ['data-tail-scroll'] })
    })
    const cdp = webkit ? null : await p.context().newCDPSession(p)
    const touch = (type, y, by = 0) => webkit
      ? list.evaluate((e, { type, y, by }) => { const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true }); Object.defineProperty(event, 'touches', { value: type === 'touchEnd' ? [] : [{ clientX: 150, clientY: y }] }); e.scrollTop -= by; e.querySelector('[data-message-row]').dispatchEvent(event) }, { type, y, by })
      : cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 150, y }] })
    await touch('touchStart', 100)
    let gone = false
    for (let i = 1; i <= 10; i++) { await touch('touchMove', 100 + 6 * i, 6); await p.waitForTimeout(20); if (!gone && !(await box.evaluate((e) => e === document.activeElement))) { await size(false); gone = true } }
    await touch('touchEnd', 160)
    // Well past the moment the page has settled.
    await p.waitForTimeout(1500)
    const state = await list.getAttribute('data-tail-scroll')
    if (state !== 'paused') { followed++; console.log(`     time ${n + 1}: ${state}: ${(await p.evaluate(() => window.trace)).join(' | ')}`) }
    await p.context().close()
  }
  check(`the list never follows again after a short pull at its end (12 times)`, followed === 0, followed)
} else if (which === 'both') {
  // The pull and the box that folds, together: the keyboard goes during the pull, the box folds when the finger lifts.
  const webkit = engine === 'webkit'
  for (const [name, query] of onlyClassic ? [['classic', '']] : [['classic', ''], ['rich', '?rich']]) for (const draft of ['', 'half a message']) {
    const what = `${name}, ${draft ? 'half a message' : 'empty'}`
    const p = await page({ ...(webkit ? { ...devices['iPhone 15'], keyboard: true } : phone), query })
    const full = p.viewportSize()
    // Android shrinks the page for its keyboard, iOS only the visual viewport.
    const size = async (keyboard) => webkit
      ? p.evaluate((kbd) => { window.kbd = kbd; window.visualViewport.dispatchEvent(new Event('resize')) }, keyboard ? 336 : 0)
      : p.setViewportSize({ width: full.width, height: full.height - (keyboard ? 300 : 0) })
    const list = p.locator('[data-message-list]')
    const box = p.locator('[contenteditable=true]').last()
    const folded = () => p.locator('[data-composer-folded]').count().then((n) => n > 0)
    const typing = () => box.evaluate((e) => e === document.activeElement)
    const words = async () => (await box.innerText()).trim()
    await list.waitFor()
    await size(false)
    await list.locator('[data-message-row]').first().waitFor()
    await p.waitForTimeout(400)
    check(`${what}: starts folded`, await folded())
    const open = async () => {
      await box.tap()
      if (draft && !(await words())) await p.keyboard.type(draft)
      await size(true)
      await p.waitForTimeout(400)
    }
    const cdp = webkit ? null : await p.context().newCDPSession(p)
    // WebKit has no way to move a real finger here: the same events, and the list moved as the finger would.
    const touch = (type, y, by = 0) => webkit
      ? list.evaluate((e, { type, y, by }) => { const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true }); const at = { clientX: 150, clientY: y }; Object.defineProperty(event, 'touches', { value: type === 'touchEnd' ? [] : [at] }); e.scrollTop -= by; e.querySelector('[data-message-row]').dispatchEvent(event) }, { type, y, by })
      : cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 150, y }] })
    // One pull; the keyboard's room comes back while the finger is still down, as on a phone.
    const pull = async (far, withKeyboard) => {
      await touch('touchStart', 100)
      let gone = !withKeyboard
      for (let i = 1; i <= 10; i++) {
        await touch('touchMove', 100 + (far * i) / 10, far / 10)
        await p.waitForTimeout(20)
        if (!gone && !(await typing())) { await size(false); gone = true }
      }
      await p.waitForTimeout(250)
    }
    // Where one message stands on the screen.
    const mark = () => list.evaluate((e) => { const top = e.getBoundingClientRect().top; const m = [...e.querySelectorAll('[data-message-row]')].find((n) => n.getBoundingClientRect().bottom > top + 40); return m?.dataset.messageRow ?? `nothing drawn: ${e.innerText.slice(0, 80)}` })
    const place = (id) => list.evaluate((e, id) => Math.round(e.querySelector(`[data-message-row="${id}"]`)?.getBoundingClientRect().top ?? NaN), id)
    if (name === 'rich' && !draft) await p.screenshot({ path: `${out}/both-${engine}-1-writing.png` })
    // At its end the chat has nothing below: the text comes down into the keyboard's room. Only its state counts there.
    await open()
    check(`${what}: a tap opens it`, !(await folded()) && (await typing()))
    if (name === 'rich' && !draft) await p.screenshot({ path: `${out}/both-${engine}-1-writing.png` })
    await pull(60, true)
    await touch('touchEnd', 160)
    await p.waitForTimeout(500)
    check(`${what}: a short pull at the end keeps the words and doesn't follow`, (await words()).startsWith(draft) && (await list.getAttribute('data-tail-scroll')) === 'paused', [await words(), await list.getAttribute('data-tail-scroll')])
    // Until the text has stood still for half a second; says what it did meanwhile.
    const settle = async (id, why) => {
      const seen = [await place(id)]
      for (let i = 0, same = 0; i < 30 && same < 5; i++) { await p.waitForTimeout(100); const now = await place(id); same = now === seen.at(-1) ? same + 1 : 0; if (!same) seen.push(now) }
      if (seen.length > 1 || why.includes('lifted')) console.log(`     ${what}: ${why}: ${seen.join(' ')}`)
      return seen.at(-1)
    }
    // Further up, reached by a finger.
    for (let i = 0; i < 4; i++) { await pull(280, false); await touch('touchEnd', 380); await p.waitForTimeout(200) }
    const below = await list.evaluate((e) => Math.round(e.scrollHeight - e.clientHeight - e.scrollTop))
    check(`${what}: the chat is well above its end`, below > 700, below)
    let still = await mark()
    await settle(still, 'by itself after the scrolling')
    // Once without the box: what a pull does to the text here anyway.
    await pull(150, false)
    still = await mark()
    const lifted = await place(still)
    await touch('touchEnd', 250)
    const alone = await settle(still, 'a pull that never touched the box, after the finger lifted')
    check(`${what}: CONTROL, no box touched: the text stays when the finger lifts`, Math.abs(alone - lifted) <= 2, [lifted, alone])
    still = await mark()
    const stood = await settle(still, 'before the box opens')
    await open()
    await settle(still, 'after the box opened')
    check(`${what}: opening the box and the keyboard leaves the text where it is`, Math.abs((await place(still)) - stood) <= 2, [stood, await place(still)])
    const first = await mark()
    const from = await settle(first, 'before the pull')
    await pull(150, true)
    check(`${what}: the pull takes the keyboard away`, !(await typing()), await typing())
    const moved = (await place(first)) - from
    check(`${what}: the text follows the finger while the keyboard goes`, Math.abs(moved - 150) <= 25, moved)
    const id = await mark()
    const before = await place(id)
    await touch('touchEnd', 250)
    const after = await settle(id, 'after the finger lifted')
    check(`${what}: the text stays where it was when the finger lifts`, Math.abs(after - before) <= 2, [before, after])
    check(`${what}: the box is ${draft ? 'open' : 'folded'} afterwards`, (await folded()) === (draft === '' && !(await typing())), await folded())
    check(`${what}: the words are still there`, (await words()) === draft || (!draft && (await words()).length < 60), await words())
    check(`${what}: the list doesn't follow`, (await list.getAttribute('data-tail-scroll')) === 'paused', await list.getAttribute('data-tail-scroll'))
    await p.waitForTimeout(500)
    check(`${what}: the keyboard stays away`, !(await typing()))
    if (name === 'rich') await p.screenshot({ path: `${out}/both-${engine}-${draft ? '3-half' : '2-empty'}.png` })
    // Return, in a box that was folded or open.
    await box.tap()
    await size(true)
    await p.waitForTimeout(300)
    await p.keyboard.press('End')
    if (!draft) await p.keyboard.type('one')
    if (webkit) await p.keyboard.press('Enter')
    else {
      const key = { key: 'Enter', code: '', windowsVirtualKeyCode: 13, text: '\r' }
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key, text: undefined })
    }
    await p.waitForTimeout(300)
    await p.keyboard.type('two')
    const text = (await words()).replace(/\n+/g, '\n')
    check(`${what}: Return is a new line`, (await p.evaluate(() => window.sent.length)) === 0 && text === `${draft || 'one'}\ntwo`, text)
    if (!webkit) {
      const back = async () => { const took = await p.evaluate(() => { const top = window.watchers.pop(); if (!top) return false; top.requestClose(); return true }); await p.waitForTimeout(500); return took }
      await size(false)
      const plus = p.getByRole('button', { name: /attach files, model and settings/i }).first()
      for (const state of ['open', 'folded']) {
        if (state === 'folded') {
          await box.tap(); await p.keyboard.press('Control+a'); await p.keyboard.press('Delete')
          await p.evaluate(() => { window.clicks = []; for (const type of ['touchstart', 'touchend', 'touchcancel', 'click']) document.addEventListener(type, (e) => window.clicks.push(`${type} ${e.target.tagName}.${String(e.target.className).slice(0, 40)}`), true) })
          await list.tap({ position: { x: 5, y: 60 } }); await p.waitForTimeout(400)
          if (!(await folded())) { check(`${what}: a tap beside the empty box folds it`, false, [await words(), await p.evaluate(() => window.clicks), await typing()]); continue }
        }
        const was = await words()
        await plus.tap()
        await p.getByRole('dialog').first().waitFor()
        await p.waitForTimeout(400)
        const took = await back()
        check(`${what}: Back closes the settings of the ${state} box`, took && (await p.getByRole('dialog').count()) === 0 && (await words()) === was, [took, await words()])
        check(`${what}: with nothing open Back is the page's, ${state} box`, !(await back()))
      }
    }
    await p.context().close()
  }
} else if (which === 'ours') {
  // The new message box under a chat, the way our own build has it.
  const webkit = engine === 'webkit'
  const p = await page(webkit ? { ...devices['iPhone 15'], keyboard: true } : phone)
  if (!webkit) await p.evaluate(() => { window.shared = []; navigator.share = async (data) => { window.shared.push(data) } })
  const box = p.locator('[contenteditable=true]').last()
  const enter = async () => {
    if (webkit) return p.keyboard.press('Enter')
    const cdp = await p.context().newCDPSession(p)
    const key = { key: 'Enter', code: '', windowsVirtualKeyCode: 13, text: '\r' }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key, text: undefined })
  }
  const sent = () => p.evaluate(() => window.sent)
  await p.locator('[data-message-list]').waitFor()
  await box.tap()
  await p.keyboard.type('one')
  await enter()
  await p.keyboard.type('two')
  await p.waitForTimeout(200)
  check('Return is a new line and sends nothing', (await sent()).length === 0 && (await box.innerText()).replace(/\n+/g, '\n').trim() === 'one\ntwo', [await sent(), await box.innerText()])
  await p.screenshot({ path: `${out}/ours-${engine}.png` })
  await p.evaluate(() => window.loading(true))
  const send = p.getByRole('button', { name: /^(send message|waiting to send)$/ })
  check('the button works while the chat loads', await send.isEnabled())
  await send.tap()
  check('nothing goes yet', (await sent()).length === 0, await sent())
  const label = () => p.locator('.composer-shell button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')).filter((l) => /send|wait|lock/i.test(l ?? '')).join())
  console.log('     after the tap:', await label(), JSON.stringify(await box.innerText()))
  await p.evaluate(() => window.loading(false))
  await p.waitForFunction(() => window.sent.length > 0, null, { timeout: 4000 }).catch(() => {})
  console.log('     when loaded:', await label(), JSON.stringify(await box.innerText()))
  check('then it goes, once', JSON.stringify((await sent()).map((t) => t.replace(/\n+/g, '\n'))) === '["one\\ntwo"]', await sent())
  if (!webkit) {
    const share = p.getByRole('button', { name: 'Share reply' }).last()
    await share.tap()
    const shared = await p.evaluate(() => window.shared)
    check('a reply goes to the share sheet', shared.length === 1 && shared[0].text.startsWith('Take the'), shared)
    await box.tap()
    await p.keyboard.type('half a message')
    const cdp = await p.context().newCDPSession(p)
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 200, y }] })
    await touch('touchStart', 200)
    for (let i = 1; i <= 10; i++) { await touch('touchMove', 200 + i * 12); await p.waitForTimeout(16) }
    await touch('touchEnd')
    await p.waitForTimeout(300)
    const typing = await box.evaluate((e) => e === document.activeElement)
    check('a pull puts the keyboard away, the draft stays', !typing && (await box.innerText()).trim() === 'half a message', [typing, await box.innerText()])
    await p.getByRole('button', { name: /attach files, model and settings|chat options/i }).first().tap()
    await p.getByRole('dialog').first().waitFor()
    await p.waitForTimeout(400)
    await p.screenshot({ path: `${out}/ours-sheet.png` })
    const took = await p.evaluate(() => { const top = window.watchers.pop(); if (!top) return false; top.requestClose(); return true })
    await p.waitForTimeout(500)
    check("Back closes the chat's settings", took && (await p.getByRole('dialog').count()) === 0, [took, await p.getByRole('dialog').count()])
  }
} else if (engine === 'webkit' && which === 'return') {
  const iphone = devices['iPhone 15']
  // An iPad says it is a Mac, and Lexical then doesn't take it for iOS.
  const ipad = { ...devices['iPad Pro 11'], userAgent: devices['Desktop Safari'].userAgent }
  for (const [name, options, keys, wanted] of [
    ['iPhone, Return', { ...iphone, keyboard: true }, ['Enter'], { sent: 0, text: 'one\ntwo', blocks: 2 }],
    ['iPhone, Return with Shift on', { ...iphone, keyboard: true }, ['Shift+Enter'], { sent: 0, text: 'one\ntwo', blocks: 2 }],
    ['iPad, Return', { ...ipad, keyboard: true }, ['Enter'], { sent: 0, text: 'one\ntwo', blocks: 2 }],
    ['iPad, Return with Shift on', { ...ipad, keyboard: true }, ['Shift+Enter'], { sent: 0, text: 'one\ntwo', blocks: 2 }],
    ['iPad, attached keyboard', ipad, ['Enter'], { sent: 1, text: 'onetwo', blocks: 1 }],
    ['Mac, Enter', devices['Desktop Safari'], ['Enter'], { sent: 1, text: 'onetwo', blocks: 1 }],
  ]) {
    const p = await page(options)
    const box = p.locator('[contenteditable=true]')
    await box.click()
    await p.keyboard.type('one')
    for (const key of keys) await p.keyboard.press(key)
    await p.keyboard.type('two')
    const got = await p.evaluate(() => ({ sent: window.sent, text: window.text, blocks: document.querySelector('[contenteditable=true]').children.length }))
    check(name, JSON.stringify(got) === JSON.stringify(wanted), got)
    await p.context().close()
  }
  const p = await page({ ...iphone, keyboard: true })
  await p.locator('[contenteditable=true]').click()
  await p.keyboard.type('- one')
  await p.keyboard.press('Enter')
  await p.keyboard.type('two')
  const items = await p.locator('[contenteditable=true] li').count()
  check('iPhone, Return in a list starts the next item', items === 2, items)
  await p.screenshot({ path: `${out}/return-iphone.png` })
} else if (which === 'return') {
  for (const [name, options, code, wanted] of [
    ['phone, on-screen Return', phone, '', { sent: 0, text: 'one\ntwo' }],
    ['phone, attached keyboard', phone, 'Enter', { sent: 1, text: 'onetwo' }],
    ['computer, Enter', devices['Desktop Chrome'], 'Enter', { sent: 1, text: 'onetwo' }],
    ['computer, dictation tool', devices['Desktop Chrome'], '', { sent: 1, text: 'onetwo' }],
  ]) {
    const p = await page(options)
    await p.locator('[contenteditable=true]').click()
    await p.keyboard.type('one')
    const cdp = await p.context().newCDPSession(p)
    const key = { key: 'Enter', code, windowsVirtualKeyCode: 13, text: '\r' }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key, text: undefined })
    await p.keyboard.type('two')
    const got = await p.evaluate(() => ({ sent: window.sent, text: window.text }))
    check(name, JSON.stringify(got) === JSON.stringify(wanted), got)
    if (name.includes('Return')) await p.screenshot({ path: `${out}/return-phone.png` })
    await p.context().close()
  }
} else if (which === 'strip') {
  const p = await page(phone)
  await p.getByText('Shared with iii').waitFor()
  await p.locator('[contenteditable=true]').tap()
  await p.keyboard.type('Here it is')
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${out}/strip-1-waits.png` })
  await p.getByRole('button', { name: /^Add to message: timetable/ }).tap()
  await p.getByText('Added').waitFor()
  await p.waitForTimeout(500)
  const text = await p.locator('[contenteditable=true]').innerText()
  check('it goes behind what was written, with its file', text.trim().startsWith('Here it is') && text.includes('The timetable from the station') && text.includes(process.env.FILE ?? 'Image #1'), text)
  await p.screenshot({ path: `${out}/strip-2-added.png` })
} else if (which === 'swipe') {
  // A finger on the chat list. WebKit takes no real touches from a script: there it gets their pointer events.
  const webkit = engine === 'webkit'
  const start = async (query = '') => {
    const p = await page({ ...(webkit ? devices['iPhone 15'] : phone), query })
    await p.getByRole('button', { name: 'open Tidy the photo folder' }).waitFor()
    await p.waitForTimeout(300)
    const cdp = webkit ? null : await p.context().newCDPSession(p)
    const touch = (type, x, y) => webkit
      ? p.evaluate(({ type, x, y }) => {
          const name = { touchStart: 'pointerdown', touchMove: 'pointermove', touchEnd: 'pointerup' }[type]
          if (type === 'touchStart') {
            window.under = document.elementFromPoint(x, y)
            // Off the screen, or something lies over the row: say what.
            if (!window.under?.closest('.row-swipe')) throw new Error(`no row under the finger at ${Math.round(x)},${Math.round(y)} of ${innerWidth}x${innerHeight}, but ${window.under?.outerHTML.slice(0, 200) ?? 'nothing'}`)
          }
          window.under.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
        }, { type, x, y })
      : cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    let at
    const move = async (title, dx, dy = 0, { hold } = {}) => {
      // On a small phone the row can be further down.
      await p.getByRole('button', { name: `open ${title}` }).scrollIntoViewIfNeeded()
      await p.waitForTimeout(100)
      const box = await p.getByRole('button', { name: `open ${title}` }).boundingBox()
      at = [box.x + box.width - 60, box.y + box.height / 2]
      await touch('touchStart', ...at)
      for (let i = 1; i <= 12; i++) { at = [at[0] + dx / 12, at[1] + dy / 12]; await touch('touchMove', ...at); await p.waitForTimeout(16) }
      await p.waitForTimeout(150)
      if (!hold) await up()
    }
    const up = async () => { await touch('touchEnd', ...at); await p.waitForTimeout(450) }
    const row = (title) => p.getByRole('button', { name: `open ${title}` })
    const actions = () => p.locator('[data-row-actions]').count()
    return { p, move, up, row, actions }
  }
  const { p, move, up, row, actions } = await start()
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  check('the page is no wider than the phone', wide === 0, wide)
  await move('Tidy the photo folder', -90)
  check('a short swipe leaves two buttons', (await p.locator('[data-row-actions] button').count()) === 2, await actions())
  await p.screenshot({ path: `${out}/swipe-${engine}-1-buttons.png` })
  const places = await p.locator('[data-row-actions] button').evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), b.scrollHeight > b.clientHeight] }))
  check('each is 58px wide with its label in full', places.every(([w, , cut]) => w === 58 && !cut), places)
  await row('Compare the two flats').tap()
  await p.waitForTimeout(400)
  check('a tap elsewhere closes it', (await actions()) === 0, await actions())
  await p.evaluate(() => { window.opened = [] })
  await move('Tidy the photo folder', -90)
  await p.getByRole('button', { name: 'snooze Tidy the photo folder' }).tap()
  await p.getByRole('menuitem', { name: 'Tomorrow' }).waitFor()
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${out}/swipe-${engine}-2-snooze.png` })
  await p.getByRole('menuitem', { name: 'Tomorrow' }).tap()
  await p.waitForTimeout(400)
  check('Snooze asks how long, and it is gone', (await row('Tidy the photo folder').count()) === 0)
  await move('Compare the two flats', -290, 0, { hold: true })
  await p.screenshot({ path: `${out}/swipe-${engine}-3-long.png` })
  await up()
  await p.waitForTimeout(400)
  check('a long swipe archives', (await row('Compare the two flats').count()) === 0)
  check('with Undo', await p.locator('[data-undo-notice]').isVisible())
  await p.screenshot({ path: `${out}/swipe-${engine}-4-undo.png` })
  await p.locator('[data-undo-notice] button').tap()
  await p.waitForTimeout(300)
  check('and Undo brings it back, closed', (await row('Compare the two flats').count()) === 1 && (await actions()) === 0)
  check('no swipe opened a chat', (await p.evaluate(() => window.opened.length)) === 0, await p.evaluate(() => window.opened))
  // The open chat, and the last one of the list.
  for (const title of ['Which train gets me there before nine', 'Paint for the fence']) {
    await row(title).scrollIntoViewIfNeeded()
    await p.waitForTimeout(200)
    await move(title, -290)
    await p.waitForTimeout(500)
    check(`"${title}" goes`, (await row(title).count()) === 0)
    await p.locator('[data-undo-notice] button').tap()
    await p.waitForTimeout(300)
    const x = await row(title).evaluate((e) => Math.round(e.getBoundingClientRect().x))
    check('and Undo brings it back in its place, closed', x >= 0 && x < 20 && (await actions()) === 0, [x, await actions()])
  }
  // Large text, and the longest word.
  await row('Compare the two flats').scrollIntoViewIfNeeded()
  await move('Compare the two flats', -290)
  // Its notice lies over the end of the list, and goes by itself. The test's mouse still lies where Undo was tapped, which no phone has.
  const notice = p.locator('[data-undo-notice]')
  if (webkit) {
    await p.waitForTimeout(6500)
    console.log(`     with the mouse left on it the notice is ${await notice.count() ? 'still there' : 'gone'} after 6.5 s`)
    await p.mouse.move(5, 5)
  }
  await notice.waitFor({ state: 'detached', timeout: 8000 })
  check('the notice goes by itself', true)
  await p.getByText('Archived', { exact: true }).last().scrollIntoViewIfNeeded()
  await p.getByText('Archived', { exact: true }).last().tap()
  await row('Compare the two flats').waitFor()
  await p.evaluate(() => { document.documentElement.style.fontSize = '20px' })
  await row('Compare the two flats').scrollIntoViewIfNeeded()
  await p.waitForTimeout(300)
  await move('Compare the two flats', -60)
  const word = await p.getByRole('button', { name: 'unarchive Compare the two flats' }).evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e.lastChild); return [r.getBoundingClientRect().width, e.clientWidth, e.scrollHeight - e.clientHeight] })
  check('"Unarchive" fits with large text', word[0] <= word[1] && word[2] <= 0, word)
  await p.screenshot({ path: `${out}/swipe-${engine}-7-large.png` })
  await p.getByRole('button', { name: 'unarchive Compare the two flats' }).tap()
  await p.waitForTimeout(700)
  await p.evaluate(() => { document.documentElement.style.fontSize = '' })
  await p.locator('.conversation-list-scroll').evaluate((e) => { e.scrollTop = 0 })
  await p.waitForTimeout(300)
  await p.evaluate(() => { window.opened = [] })
  await row('Write to the caterer').tap()
  check('a tap still does', (await p.evaluate(() => window.opened.join())) === 'chat-4', await p.evaluate(() => window.opened))
  if (!webkit) {
    const top = () => p.locator('.conversation-list-scroll').evaluate((e) => e.scrollTop)
    await move('Write to the caterer', 0, -150)
    check('up and down still scrolls', (await top()) > 60 && (await actions()) === 0, [await top(), await actions()])
    const before = await top()
    await move('Learn ten words of Danish', -90, 20)
    check('a slanted swipe swipes and does not scroll', (await actions()) === 1 && (await top()) === before, [await actions(), before, await top()])
    await move('What to pack', 0, 60)
    check('scrolling closes it', (await actions()) === 0, await actions())
  }
  await p.context().close()
  const settings = await start('?settings')
  await settings.move('Tidy the photo folder', -90)
  await settings.p.screenshot({ path: `${out}/swipe-${engine}-5-settings-light.png` })
  await settings.p.getByRole('combobox', { name: 'Swipe a chat' }).tap()
  await settings.p.getByRole('option', { name: 'Pin' }).tap()
  await settings.p.waitForTimeout(400)
  await settings.move('Tidy the photo folder', -290)
  await settings.p.waitForTimeout(500)
  await settings.p.screenshot({ path: `${out}/swipe-${engine}-6-pinned.png` })
  check('Pin chosen in Settings pins', await settings.p.locator('[data-conversation-id="chat-2"][data-pinned]').count() === 1)
} else if (which === 'share') {
  const p = await page(phone)
  // A test browser has no share sheet: note what it would get.
  await p.evaluate(() => { window.shared = []; navigator.share = async (data) => { window.shared.push(data) } })
  await p.getByRole('button', { name: 'More reply actions' }).tap()
  const item = p.getByRole('menuitem', { name: 'Share…' })
  await item.waitFor()
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${out}/share-menu.png` })
  await item.tap()
  const shared = await p.evaluate(() => window.shared)
  check('the reply goes to the share sheet, once', shared.length === 1 && shared[0].text.startsWith('Take the **07:12**'), shared)
} else if (which === 'pull') {
  const draft = () => p.evaluate(() => ({ typing: document.activeElement?.isContentEditable === true, text: document.querySelector('[contenteditable=true]').textContent }))
  const top = () => p.locator('[data-message-list]').evaluate((e) => e.scrollTop)
  // A real finger, moved in small steps.
  const drag = async (dx, dy) => {
    const cdp = await p.context().newCDPSession(p)
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    await touch('touchStart', 200, 250)
    for (let i = 1; i <= 10; i++) { await touch('touchMove', 200 + (dx * i) / 10, 250 + (dy * i) / 10); await p.waitForTimeout(16) }
    await touch('touchEnd')
    await p.waitForTimeout(300)
  }
  let p = await page(phone)
  const start = async () => { await p.locator('[data-message-list]').waitFor(); await p.waitForTimeout(500); await p.locator('[contenteditable=true]').click(); await p.keyboard.type('half a message') }
  await start()
  await drag(120, 5)
  check('a drag across leaves the keyboard', (await draft()).typing, await draft())
  await drag(0, -100)
  check('a push up leaves it', (await draft()).typing, await draft())
  const before = await top()
  await drag(0, 120)
  const after = await draft()
  check('a pull puts it away and keeps the draft', !after.typing && after.text === 'half a message', after)
  check('and still scrolls the list', (await top()) < before - 40, [before, await top()])
  await p.screenshot({ path: `${out}/pull-phone.png` })
  // The keyboard closes under a short pull: the list must not follow again.
  await p.context().close()
  p = await page(phone)
  await p.setViewportSize({ width: 412, height: 500 })
  await start()
  await drag(0, 60)
  await p.setViewportSize({ width: 412, height: 840 })
  await p.waitForTimeout(500)
  const tail = await p.locator('[data-message-list]').getAttribute('data-tail-scroll')
  check('the list is not following after the keyboard closed', tail === 'paused', tail)
} else {
  const p = await page(phone)
  // Chromium's own watcher, asked to close the way Android's Back asks it.
  const back = async () => {
    const took = await p.evaluate(() => { const w = window.watchers.pop(); if (!w) return false; w.requestClose(); return true })
    await p.waitForTimeout(400)
    return took
  }
  const dialogs = () => p.getByRole('dialog').count()
  const menus = () => p.getByRole('menu').count()
  check('nothing open: Back leaves', (await back()) === false)
  await p.getByText('Open dialog').tap()
  await p.getByText('Open menu').tap()
  await p.getByRole('menuitem').waitFor()
  await p.screenshot({ path: `${out}/back-1-menu.png` })
  await back()
  check('first Back closes the menu only', (await menus()) === 0 && (await dialogs()) === 1, [await menus(), await dialogs()])
  await back()
  check('second Back closes the dialog', (await dialogs()) === 0, await dialogs())
  check('third Back leaves', (await back()) === false)
  await p.getByText('Open picture').tap()
  await p.getByRole('dialog').waitFor()
  await back()
  check('Back closes the picture', (await dialogs()) === 0, await dialogs())
  await p.getByText('Open sheet').tap()
  await p.getByRole('dialog').waitFor()
  await p.getByRole('dialog').getByText('First').first().tap()
  await p.getByRole('button', { name: /^Back from/ }).waitFor()
  await p.waitForTimeout(400)
  await back()
  const page2 = await p.getByRole('button', { name: /^Back from/ }).isVisible()
  check('Back in a sheet returns to its first page', !page2 && (await dialogs()) === 1, [page2, await dialogs()])
  await back()
  check('then closes the sheet', (await dialogs()) === 0, await dialogs())
}
await browser.close()
console.log(bad ? `${bad} FAILED` : 'all ok')
process.exit(bad ? 1 : 0)
