// A finger holds Delete on a real Gboard, in Chrome on an Android emulator: the code before, and with the change.
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const { _android } = createRequire(process.env.TRY_REQUIRE)('@playwright/test')
const pics = process.env.TRY_PICS
mkdirSync(pics, { recursive: true })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const [device] = await _android.devices()
/** Nothing here may wait for ever: what hangs is named, with a picture. */
const within = (ms, what, job) => Promise.race([job, sleep(ms).then(() => { throw new Error(`${what}: nothing after ${ms / 1000} s`) })])
const sh = async (line) => (await within(40_000, line.slice(0, 60), device.shell(line))).toString().trim()
const shot = (name) => within(20_000, 'picture', device.screenshot({ path: `${pics}/${name}.png` })).catch((e) => console.log('no picture', String(e).slice(0, 100)))
console.log('ANDROID', await sh('getprop ro.build.version.release'), '| KEYBOARD', await sh('settings get secure default_input_method'))
console.log('CHROME', await sh('dumpsys package com.android.chrome | grep versionName | head -1'), '| GBOARD', await sh('dumpsys package com.google.android.inputmethod.latin | grep versionName | head -1'))
await sh('settings put secure show_ime_with_hard_keyboard 1')
const size = (await sh('wm size')).match(/(\d+)x(\d+)/).slice(1).map(Number)
/** The keys of the keyboard that is up, by what a screen reader calls them. */
async function keys() {
  await sh('uiautomator dump --windows /sdcard/w.xml').catch(() => '')
  const xml = await sh('cat /sdcard/w.xml').catch(() => '')
  const found = new Map()
  for (const [node] of xml.matchAll(/<node [^>]*>/g)) {
    if (!/inputmethod/.test(node)) continue
    const name = (node.match(/content-desc="([^"]*)"/)?.[1] || node.match(/ text="([^"]*)"/)?.[1] || '').toLowerCase()
    const box = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
    if (name && box) found.set(name, [Math.round((box[0] + box[2]) / 2), Math.round((box[1] + box[3]) / 2)])
  }
  return found
}
/** Chrome on a phone that isn't a test build reads its switches only as the debugged app. */
async function chrome() {
  await sh('am set-debug-app --persistent com.android.chrome')
  for (let n = 1; ; n++) {
    try { return await within(70_000, 'Chrome', device.launchBrowser()) }
    catch (e) { console.log('CHROME, try', n, String(e).slice(0, 200)); await shot(`chrome-${n}`); if (n === 3) throw e }
  }
}
const end = (e) => { console.log('STOPPED', String(e?.stack ?? e).slice(0, 600)); return shot('stopped').then(() => process.exit(2)) }
process.on('unhandledRejection', end)
process.on('uncaughtException', end)
let spot = null
const results = {}
for (const version of ['before', 'after']) {
  const context = await chrome()
  context.setDefaultTimeout(30_000)
  const page = context.pages()[0] ?? (await context.newPage())
  page.on('pageerror', (e) => console.log('PAGE', String(e).slice(0, 300)))
  await page.goto(`http://10.0.2.2:8099/${version}/`)
  await page.waitForFunction(() => window.term && window.grid, null, { timeout: 60_000 })
  await sleep(1500)
  const sent = () => page.evaluate(() => window.sent.splice(0).join(''))
  await page.evaluate(() => {
    window.seen = []
    for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionend'])
      document.addEventListener(type, (e) => window.seen.push([type, e.key ?? e.inputType ?? e.data, e.keyCode ?? '', e.repeat ? 'repeat' : ''].join(' ').trim()), true)
  })
  await sh(`input tap ${Math.round(size[0] / 2)} ${Math.round(size[1] * 0.35)}`)
  await sleep(4000)
  const up = await keys()
  await shot(`${version}-1-keyboard`)
  console.log(version, 'KEYS', [...up.keys()].join(' | ').slice(0, 600))
  const view = await page.evaluate(() => [window.visualViewport.height * devicePixelRatio, screen.height * devicePixelRatio])
  console.log(version, 'VIEW', view, 'SCREEN', size)
  const named = [...up].find(([name]) => /^(delete|backspace)/.test(name))?.[1]
  const press = async (x, y, ms = 0) => { await sh(ms ? `input swipe ${x} ${y} ${x} ${y} ${ms}` : `input tap ${x} ${y}`); await sleep(ms ? 900 : 450) }
  // Without names: the right end of the third row of letters, looked for from below.
  const x = Math.round(size[0] * 0.945)
  spot ??= named ?? null
  for (let y = 0.9; !spot && y > 0.72; y -= 0.015) {
    await sent()
    await press(x, Math.round(size[1] * y))
    if ((await sent()) === '\x7f') spot = [x, Math.round(size[1] * y)]
  }
  console.log(version, 'DELETE AT', spot, named ? 'by name' : 'by looking')
  await shot(`${version}-1b-found`)
  if (!spot) throw new Error('no Delete key found')
  const at = spot
  const row = 147 * (size[0] / 1080)
  const guess = { l: [size[0] * 0.9, at[1] - row], s: [size[0] * 0.2, at[1] - row], space: [size[0] * 0.5, at[1] + row] }
  const tap = async (name) => { await press(...(up.get(name) ?? guess[name]).map(Math.round)); return true }
  const out = (results[version] = { named: !!named })
  await sent()
  await press(...at); await sleep(500)
  out.once = await sent()
  await press(...at, 3000)
  out.held = await sent()
  out.events = (await page.evaluate(() => window.seen.splice(0))).slice(0, 24)
  await shot(`${version}-2-held`)
  let typed = 0
  for (const letter of ['l', 's', 'space']) typed += await tap(letter)
  await sleep(1200)
  out.typed = typed === 3 ? await sent() : 'keys not found'
  await shot(`${version}-3-typed`)
  await press(...at, 1500)
  out.heldAfterTyping = await sent()
  await context.close()
}
writeFileSync(`${pics}/results.json`, JSON.stringify(results, null, 2))
const count = (text) => [...text].filter((c) => c === '\x7f').length
let red = 0
const check = (what, good) => { if (!good) red++; console.log(good ? 'ok ' : 'RED', what) }
for (const [version, r] of Object.entries(results))
  console.log('RESULT', version, JSON.stringify({ named: r.named, once: r.once, held: count(r.held), heldRaw: r.held.slice(0, 20), typed: r.typed, heldAfterTyping: count(r.heldAfterTyping), events: r.events }))
const { after } = results
check('one tap deletes one character', after.once === '\x7f')
check('held for three seconds it goes on deleting', count(after.held) >= 10)
check('held, it sends nothing but deletions', /^[\x7f\x17]*$/.test(after.held))
check('what is typed arrives once and alone', after.typed === 'ls ')
check('it goes on deleting after typing too', count(after.heldAfterTyping) >= 5)
console.log(red ? `-- ${red} RED` : '-- ALL GREEN')
process.exit(red ? 1 : 0)
