// Run from ade/web in the workflow. Only the shop is a fixture.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium, expect } from '@playwright/test'

const [, , scene, out] = process.argv
assert(['takes-over', 'answers'].includes(scene) && out)
const engine = 'ws://127.0.0.1:27630'
assert.equal(process.env.III_URL, engine)
assert.equal(process.env.III_ENGINE_WS_URL, engine)
const consoleUrl = 'http://127.0.0.1:27633/#/worker/browser/browser'
const shopUrl = 'http://shop.example/prints/tidal-pool'
const title = 'Tidal Pool · Print shop'
const message = 'What should we write on the gift card?'
const note = 'For your new home!'
const options = ['Gift wrap', 'Matching postcard', 'Oak hanger', 'Cotton ribbon']
const extras = 'Extras for your print'
const photo = 'Photo for the back of the card'

const shop = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,">
<style>
* { box-sizing:border-box }
body { margin:0; background:#fffdf7; color:#182f3d; font:16px Arial,sans-serif }
header { height:68px; border-bottom:1px solid #dddcd5; display:flex; align-items:center;
  justify-content:space-between; padding:0 6vw; font-size:14px }
strong { font: bold 24px Georgia,serif; letter-spacing:-1px }
strong::before { content:""; display:inline-block; background:#ed6642;
  border-radius:50%; width:18px; height:18px; margin-right:10px; vertical-align:-1px }
main { display:grid; grid-template-columns:1.13fr 1fr; gap:7vw; align-items:center;
  max-width:1230px; margin:auto; padding:4vh 5vw }
figure { margin:0; height:calc(92vh - 68px); min-height:408px; background:#e5e9e3;
  display:grid; place-items:center; overflow:hidden }
svg { height:min(66vh,36vw); background:#fffaef; padding:2vw;
  box-shadow:5px 13px 21px #243d4038, 1px 2px 3px #243d4024; transform:rotate(-4deg) }
small { font-size:12px; letter-spacing:2px; font-weight:bold; color:#536664 }
h1 { margin:10px 0 0; font:normal clamp(36px,4vw,56px) Georgia,serif; letter-spacing:-2px }
p { margin:9px 0 22px; color:#526365; font-size:15px }
section { max-width:408px }
label,button,select { font:inherit; color:inherit }
button,.file,select { background:transparent; border:1px solid #bdc6c1;
  border-radius:6px; width:100%; text-align:left; display:block; padding:11px 15px }
.file { position:relative; overflow:hidden }
input { position:absolute; inset:0; opacity:0; width:100%; height:100% }
span { float:right; font-size:18px }
select { padding:6px; font-size:15px; margin:7px 0 14px }
option { padding:4px 9px }
option:checked { background:#dbe9e4 linear-gradient(#dbe9e4,#dbe9e4); color:#162f3d }
label[for] { display:block; margin-top:16px; font-weight:600; font-size:14px }
footer { background:#193f50; color:white; padding:15px; text-align:center;
  margin-top:20px; font-weight:bold; border-radius:6px }
</style>
<header><strong>Print shop</strong> <div>Collection &nbsp; / &nbsp; Coast &nbsp; / &nbsp; 03</div></header>
<main>
<figure>
<svg viewBox="0 0 300 380" role="img" aria-label="Sunset over a rocky bay">
  <rect width="300" height="380" fill="#f49b72"/>
  <circle cx="201" cy="108" r="61" fill="#ffe7a8"/>
  <path fill="#316e84" d="M0 144H300V380H0Z"/>
  <path fill="#e26746" d="M0 49Q68 78 83 112L115 119L151 156L0 179Z"/>
  <path fill="#193f50" d="M0 101L44 109L74 143L112 158L71 169L0 172Z"/>
  <path fill="#ffebba" d="M148 144H254L167 150L237 154L174 159L230 162L182 167L219 172L200 176L163 169L200 163L149 158L201 153Z"/>
  <path fill="#85c3b5" d="M0 201Q100 184 210 200T300 197V380H0Z"/>
  <path fill="#fbefcc" d="M0 213Q43 210 118 227T277 230L300 233V380H0Z"/>
  <path fill="#ed6642" d="M0 218Q97 238 118 258T202 295Q91 318 40 380H0Z"/>
  <path fill="#193f50" d="M300 166L262 176L229 221L266 228L190 242L159 263L223 270L253 289L157 315L90 380H300Z"/>
  <path fill="none" stroke="#193f50" stroke-width="3" d="M91 53q9 -3 15 4q5 -8 14 -9M125 67q8 -2 12 4q5 -7 13 -7"/>
</svg>
</figure>
<section>
  <small>COAST &nbsp; / &nbsp; ART PRINT</small>
  <h1>Tidal Pool</h1>
  <p>30 × 40 cm &nbsp; · &nbsp; Matte cotton paper &nbsp; · &nbsp; $32</p>
  <button id="prompt" onclick="window.prompt('${message}', '${note}')">Add a gift message <span>+</span></button>
  <label for="list">${extras}</label>
  <select id="list" multiple size="4">${options.map((text, i) =>
    `<option${i === 0 ? ' selected' : ''}>${text}</option>`).join('')}</select>
  <label class="file">Add a photo to the card <span>+</span>
    <input id="file" type="file" accept="image/*" aria-label="${photo}">
  </label>
  <footer>Add to bag &nbsp; · &nbsp; $32</footer>
</section>
</main></html>`

// A local HTTP proxy with exactly one response. No DNS, tunnels or upstream.
const fixture = createServer((request, response) => {
  if (request.method !== 'GET' || request.headers.host !== 'shop.example' || request.url !== shopUrl) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(shop)
})
fixture.on('connect', (_, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'))

// Keep the event loop free to serve Chrome while sessions::start navigates.
const run = promisify(execFile)
async function call(fn, payload) {
  const { stdout } = await run(process.env.III,
    ['call', '--engine', engine, '--timeout-ms', '50000', fn, '--json', JSON.stringify(payload)], { timeout: 60000 })
  return JSON.parse(stdout)
}

const check = expect.configure({ timeout: 20000 })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const viewport = { width: 1280, height: 800 }
const saved = new Set()

async function openConsole(browser, sessionId) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce', locale: 'en-US',
  })
  const page = await context.newPage()
  page.on('pageerror', error => console.error('Console error:', error.name))
  await page.goto(consoleUrl, { waitUntil: 'domcontentloaded', timeout: 180000 })
  const tab = page.locator('.br-ui-tab[aria-selected=true]')
  await check(tab).toHaveAttribute('data-tab-id', sessionId, { timeout: 180000 })
  await check(page.locator('.br-ui-vp-img')).toBeVisible({ timeout: 60000 })
  return page
}

async function checkShop(page) {
  await check(page.locator('.br-ui-tab.is-active .br-ui-tab-title')).toHaveText(title)
  await check(page.locator('.br-ui-url-host')).toBeVisible()
  await check(page.locator('.br-ui-url-host')).toHaveText('shop.example')
  await check(page.locator('input[name=browser-url]')).toHaveValue(shopUrl)
  await check(page.locator('.br-ui-vp-loading, .br-ui-banner, .br-ui-vp-empty')).toHaveCount(0)
  const frame = page.locator('.br-ui-vp-img[alt="live view of the current page"]')
  await check(frame).toBeInViewport({ ratio: 0.95 })
  // Check colours in the decoded screencast, including behind a question.
  // A white frame, placeholder or Chrome error page can't pass this.
  await check.poll(() => frame.evaluate(img => {
    if (!img.complete || img.naturalWidth < 800 || img.naturalHeight < 400) return false
    // The pane fits the remote viewport after its first frame.
    if (Math.abs(img.naturalWidth / img.naturalHeight - img.clientWidth / img.clientHeight) > 0.04) return false
    const canvas = document.createElement('canvas')
    canvas.width = 100
    canvas.height = 60
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, 100, 60)
    const pixels = ctx.getImageData(0, 0, 100, 60).data
    let sky = 0, sea = 0
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
      if (r > 220 && g > 130 && g < 178 && b > 90 && b < 135) sky++
      if (r < 75 && g > 85 && g < 135 && b > 110 && b < 155) sea++
    }
    return sky > 30 && sea > 15
  }), { message: 'The live frame must show the coastal print' }).toBe(true)
}

async function capture(page, state, checkState) {
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    await check(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await checkShop(page)
    await checkState()
    const png = await page.screenshot({ type: 'png', scale: 'device', animations: 'disabled', caret: 'hide' })
    assert.equal(png.readUInt32BE(16), viewport.width * 2)
    assert.equal(png.readUInt32BE(20), viewport.height * 2)
    const name = `${state}-${theme}.png`
    await writeFile(join(out, name), png, { flag: 'wx' })
    saved.add(name)
    console.log('Checked and saved', name)
  }
}

async function takeover(browser, page, session_id) {
  const bar = page.locator('.br-ui-control')
  const take = button(bar, 'Take over the page from agents')
  const holder = async () => {
    const { sessions } = await call('browser::sessions::list', {})
    return sessions.find(row => row.session_id === session_id)?.holder
  }
  // A shell call without "by" is an agent action. Refresh its two-minute
  // hold after Vite's first load, even on a slow runner.
  const result = await call('browser::evaluate', { session_id, expression: 'document.title' })
  assert.equal(result.value, title)
  await capture(page, '01-agent', async () => {
    assert.equal((await holder()).kind, 'agent')
    await check(bar.locator(':scope > span')).toBeVisible()
    await check(bar.locator(':scope > span')).toHaveText('An agent is using this page')
    await check(take).toHaveText('Take over')
    await check(take).toBeInViewport()
    await check(take).toBeEnabled()
  })
  await take.click()
  const held = (screen, words) => async () => {
    const line = screen.locator('.br-ui-control.is-held')
    await check(line.locator(':scope > span')).toBeVisible()
    await check(line.locator(':scope > span')).toHaveText(`${words}. Agents can still look`)
    const giveBack = button(line, 'Give it back to agents')
    await check(giveBack).toHaveText('Give it back')
    await check(giveBack).toBeInViewport()
    await check(giveBack).toBeEnabled()
    assert.equal((await holder()).kind, 'person')
  }
  await capture(page, '02-you', held(page, 'You have the page'))
  const other = await openConsole(browser, session_id)
  await capture(other, '03-other-screen', held(other, 'Someone on another screen has the page'))
  await button(bar, 'Give it back to agents').click()
  await check(bar).toHaveCount(0)
}

async function questions(page, session_id) {
  const tab = { session_id, by: 'person' }
  const layer = page.locator('.br-ui-ask.is-covering')
  const asks = async () => (await call('browser::ask::get', tab)).asks
  for (const [kind, heading, body] of [
    ['prompt', 'asks', message],
    ['list', '– Choose from the list', extras],
    ['file', '– Choose files', photo],
  ]) {
    assert.deepEqual(await asks(), [])
    // Ask the shop where its control is after the pane has fitted the tab.
    const { value } = await call('browser::evaluate', {
      ...tab, expression: `(() => {
        const el = document.getElementById('${kind}')
        const r = el.getBoundingClientRect()
        const x = r.left + r.width / 2, y = r.top + r.height / 2
        if (!el.contains(document.elementFromPoint(x, y))) throw Error('control covered')
        return { x, y }
      })()`,
    })
    assert(value && Number.isFinite(value.x) && Number.isFinite(value.y), `Cannot locate ${kind}`)
    const click = await call('browser::act', { ...tab, action: 'click', ...value })
    assert.equal(click.ok, true)
    const role = kind === 'prompt' ? 'alertdialog' : 'dialog'
    const card = layer.getByRole(role)
    const cancel = button(card, 'Cancel')
    await check(card).toBeVisible()
    await capture(page, kind, async () => {
      const [ask] = await asks()
      assert.equal(ask?.kind, kind)
      assert.equal(ask.site, 'shop.example')
      await check(card).toBeInViewport({ ratio: 0.99 })
      await check(card.locator('.br-ui-ask-title')).toBeVisible()
      await check(card.locator('.br-ui-ask-title')).toHaveText(`shop.example ${heading}`)
      await check(card.locator('.br-ui-ask-body')).toBeVisible()
      await check(card.locator('.br-ui-ask-body')).toHaveText(body)
      await check(page.locator('.br-ui-vp')).toHaveJSProperty('inert', true)
      const primary = button(card, kind === 'file' ? 'Choose file' : 'OK')
      for (const control of [cancel, primary]) {
        await check(control).toBeVisible()
        await check(control).toBeEnabled()
      }
      if (kind === 'prompt') {
        await check(card.getByRole('textbox')).toHaveValue(note)
      } else if (kind === 'list') {
        const list = card.getByRole('listbox', { name: extras })
        await check(list).toBeVisible()
        await check(list.locator('option')).toHaveText(options)
        await check(list.locator('option:checked')).toHaveText(options[0])
      } else {
        await check(card.locator('input[type=file]')).toHaveAttribute('accept', 'image/*')
      }
    })
    // The card ignores presses for its first 600 ms to prevent double answers.
    await page.waitForTimeout(650)
    await cancel.click()
    await check(layer).toHaveCount(0)
    await check.poll(asks).toEqual([])
  }
}

await mkdir(out, { recursive: true })
fixture.listen(27634, '127.0.0.1')
await once(fixture, 'listening')
let browser, session_id
try {
  browser = await chromium.launch({ channel: 'chrome' })
  const start = await call('browser::sessions::start', {
    url: shopUrl, preview: false, ...(scene === 'answers' ? { by: 'person' } : {}),
  })
  session_id = start.session_id
  assert(session_id && !start.error && !start.timed_out, start.error || 'The shop did not load')
  assert.equal(start.url, shopUrl)
  const page = await openConsole(browser, session_id)
  await checkShop(page)
  if (scene === 'takes-over') await takeover(browser, page, session_id)
  else await questions(page, session_id)
  assert.equal(saved.size, 6)
} catch (error) {
  // What was on the screen when a check failed: for the log only, never one of the pictures.
  const last = browser?.contexts().flatMap(context => context.pages()) ?? []
  await mkdir(`${out}-failed`, { recursive: true })
  for (const [n, page] of last.entries()) {
    await page.screenshot({ path: join(`${out}-failed`, `${scene}-${n}.png`) }).catch(() => {})
    console.error(`Page ${n}:`, (await page.locator('body').innerText().catch(() => '')).slice(0, 1500))
  }
  throw error
} finally {
  await browser?.close()
  if (session_id) await call('browser::sessions::stop', { session_id, by: 'person' }).catch(() => {})
  fixture.close()
  fixture.closeAllConnections()
}
