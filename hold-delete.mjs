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
// Nothing of the phone's own comes in between: no messages over the page, no update of Chrome while it is used.
await sh('settings put global hide_error_dialogs 1')
await sh('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS').catch((e) => console.log('grant', String(e).slice(0, 100)))
console.log('STORE', await sh('pm disable-user --user 0 com.android.vending'))
/** Why Chrome went, as the phone has it. */
const why = async () => {
  console.log('CHROME IS', (await sh('pidof com.android.chrome')) || 'gone')
  console.log('EXITS', (await sh('dumpsys activity exit-info com.android.chrome')).split('\n').filter((l) => /process=|reason=|description=|timestamp=/.test(l)).slice(0, 14).join(' ; ').replace(/\s+/g, ' ').slice(0, 1800))
  console.log('CRASHES', (await sh('logcat -b crash -d -t 120')).slice(-5000))
  console.log('ENDED', (await sh("logcat -d | grep -iE 'Killing [0-9]+:com.android.chrome|Force stopping com.android.chrome|lowmemorykiller.*chrome|installPackage|chrome.*(died|crash)' | tail -15")).slice(0, 3000))
}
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
for (const turn of ['before', 'after', 'after again']) {
  const version = turn.split(' ')[0]
  try {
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
  await shot(`${turn}-1-keyboard`)
  console.log(turn, 'KEYS', [...up.keys()].join(' | ').slice(0, 600))
  const view = await page.evaluate(() => [window.visualViewport.height * devicePixelRatio, screen.height * devicePixelRatio])
  console.log(turn, 'VIEW', view, 'SCREEN', size)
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
  console.log(turn, 'DELETE AT', spot, named ? 'by name' : 'by looking')
  await shot(`${turn}-1b-found`)
  if (!spot) throw new Error('no Delete key found')
  const at = spot
  const row = 147 * (size[0] / 1080)
  const guess = { l: [size[0] * 0.9, at[1] - row], s: [size[0] * 0.2, at[1] - row], space: [size[0] * 0.5, at[1] + row] }
  const tap = async (name) => { await press(...(up.get(name) ?? guess[name]).map(Math.round)); return true }
  const out = (results[turn] = { named: !!named, rounds: [] })
  /** What came in since the last look: the deletions, the rest, and which events the keyboard sent. */
  const look = async () => {
    const text = await sent(), seen = await page.evaluate(() => window.seen.splice(0)), kinds = {}
    for (const one of seen) kinds[one] = (kinds[one] ?? 0) + 1
    const one = { deleted: [...text].filter((c) => c === '\x7f').length, rest: text.replaceAll('\x7f', ''), kinds }
    console.log('SAW', turn, JSON.stringify(one))
    return one
  }
  /** The hidden field: what it holds and whether what is being written is drawn. */
  const field = () => page.evaluate(() => { const f = document.querySelector('textarea'); return f && { length: f.value.length, typed: f.value.replaceAll('\u00a0', ''), opacity: f.style.opacity } })
  for (let round = 1; round <= 2; round++) {
    const r = {}
    await look()
    await press(...at); await sleep(500); r.onceFresh = await look()
    await press(...at, 2000); r.heldFresh = await look()
    for (const letter of ['l', 's', 'space']) await tap(letter)
    await sleep(1200); r.typed = await look(); r.field = await field()
    await sleep(1500); await shot(`${turn}-${round}-typed`)
    await press(...at); await sleep(500); r.onceAfterTyping = await look()
    await press(...at, 2000); r.heldAfterTyping = await look()
    await shot(`${turn}-${round}-deleted`)
    // A word without an end is still being composed: the keyboard takes its letters itself, then goes on.
    for (const letter of ['s', 'l', 's']) await tap(letter)
    await sleep(600); r.composing = { ...(await look()), field: await field() }
    await press(...at, 2500); r.heldInWord = await look(); r.fieldAfter = await field()
    out.rounds.push(r)
  }
  await context.close()
  } catch (e) { console.log('BROKE OFF', turn, String(e?.stack ?? e).slice(0, 500)); results[turn] ??= { rounds: [] }; results[turn].broke = true; await shot(`${turn}-broke`); await why().catch((x) => console.log('no answer', String(x).slice(0, 200))) }
}
await why().catch((x) => console.log('no answer', String(x).slice(0, 200)))
writeFileSync(`${pics}/results.json`, JSON.stringify(results, null, 2))
let red = 0
const check = (what, good) => { if (!good) red++; console.log(good ? 'ok ' : 'RED', what) }
for (const [version, { rounds }] of Object.entries(results))
  rounds.forEach((r, n) => { for (const [what, one] of Object.entries(r)) console.log('RESULT', version, n + 1, what, JSON.stringify(one)) })
for (const turn of ['after', 'after again']) check(`${turn}: Chrome stays, both rounds done`, !results[turn].broke && results[turn].rounds.length === 2)
;[...results.after.rounds, ...results['after again'].rounds].forEach((r, n) => {
  const at = `round ${n + 1}:`
  check(`${at} one tap deletes one character`, r.onceFresh.deleted === 1)
  check(`${at} held it goes on deleting`, r.heldFresh.deleted >= 8)
  check(`${at} what is typed arrives once and alone`, r.typed.rest === 'ls ' && r.typed.deleted === 0)
  check(`${at} after typing one tap deletes one character`, r.onceAfterTyping.deleted === 1)
  check(`${at} after typing it goes on deleting`, r.heldAfterTyping.deleted >= 8)
  check(`${at} held in an unfinished word it goes on behind it`, r.heldInWord.deleted >= 5)
  check(`${at} deleting sends nothing else`, [r.onceFresh, r.heldFresh, r.onceAfterTyping, r.heldAfterTyping, r.heldInWord].every((one) => /^\x17*$/.test(one.rest)))
})
console.log(red ? `-- ${red} RED` : '-- ALL GREEN')
process.exit(red ? 1 : 0)
