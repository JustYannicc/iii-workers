// The android worker on one real emulator: does the live picture come, does a lock end it, is nothing left behind,
// does a tap by ref land, and does a chat get only the emulator it opened.
// Every adb line goes to the worker's own adb server and to the one emulator it started.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { registerWorker } = await import(join(process.env.SDK, 'dist/index.mjs'))
const [engine, R] = process.argv.slice(2), udid = 'try', ADB = join(process.env.ANDROID_HOME, 'platform-tools/adb'), API = Number(process.env.API)
let failed = 0; const began = Date.now()
const is = (what, ok, saw = '') => { if (!ok) failed++; console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(4)}s ${ok ? 'ok  ' : 'FAIL'}  ${what}${ok ? '' : ` (saw ${JSON.stringify(saw)?.slice(0, 700)})`}`); return ok }
const note = (what) => console.log(`      ${what}`), wait = (ms) => new Promise((d) => setTimeout(d, ms)), said = (e) => String(e?.message ?? e).split('\n')[0]
const until = async (ms, look) => { const at = Date.now(); for (;;) { const r = await look(); if (r) return { r, ms: Date.now() - at }; if (Date.now() - at > ms) return null; await wait(150) } }
const env = { HOME: process.env.HOME, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', III_TELEMETRY_ENABLED: 'false', ANDROID_HOME: process.env.ANDROID_HOME, ANDROID_USER_HOME: process.env.ANDROID_USER_HOME }
const start = () => { const log = openSync(join(R, 'android.log'), 'a'); return spawn(process.env.PROGRAM, ['--url', engine, '--config', join(R, 'android.yaml')], { cwd: R, env: { ...env, III_URL: engine }, stdio: ['ignore', log, log] }) }

const iii = registerWorker(engine, { workerName: 'a-person' }); await wait(1500)
// The harness says which chats there are; here two, and nobody else.
iii.registerFunction('session::get', async ({ session_id }) => (['chat-a', 'chat-b'].includes(session_id) ? { meta: { title: session_id, metadata: {} } } : null))
const ask = (fn, payload = {}, timeout_ms = 30_000, metadata) => iii.call({ function_id: `android::${fn}`, payload, timeoutMs: timeout_ms, ...(metadata && { metadata }) })
const call = (fn, more = {}, ms, metadata) => ask(fn, { udid, ...more }, ms, metadata).catch((e) => ({ no: said(e) }))
/** The same call, made by the agent of a chat. */
const by = (chat, fn, more) => call(fn, more, 60_000, { __harness_session: chat })
const state = async () => (await call('devices::list')).devices?.find((d) => d.udid === udid)?.state
let worker = start(); await until(30_000, state)
is('the worker lists the one device, off', (await state()) === 'Shutdown', await call('devices::list'))
const phone = () => { const all = JSON.parse(readFileSync(join(R, 'data/running.json'), 'utf8')); return `emulator-${all[udid].port}` }
// Should a line of ours start adb's server, it looks for nothing either: no cable, no other emulator, no network.
const adb = (...args) => execFileSync(ADB, ['-P', '5137', ...args], { env: { ...env, ANDROID_ADB_SERVER_PORT: '5137', ADB_USB: '0', ADB_EMU: '0', ADB_MDNS: '0', ADB_MDNS_AUTO_CONNECT: '0' }, encoding: 'utf8', timeout: 30_000 }).replaceAll('\r', '')
const sh = (line) => adb('-s', phone(), 'shell', line)
// What lies or runs on the emulator because of the picture.
const files = () => sh('ls /data/local/tmp | grep iii-screen; true').trim().split('\n').filter(Boolean)
// The brackets keep this line from finding itself.
const running = () => sh(`for n in $(pgrep -f '[c]om.genymobile.scrcpy.Server'); do tr '\\000' ' ' < /proc/$n/cmdline 2>/dev/null; echo; done; true`).trim().split('\n').filter((l) => l.includes('app_process'))
const clean = async (when, ms = 6000) => { const r = await until(ms, () => files().length === 0 && running().length === 0); is(`${when}: no file and no process of it on the emulator${r ? ` (${r.ms} ms)` : ''}`, !!r, [files(), running()]) }

/** Opens the picture and takes it apart as the page does. */
const KINDS = { 1: 'description', 2: 'key', 3: 'delta', 5: 'meta', 7: 'end' }
const watch = async (holder) => {
  const v = { counts: {}, sizes: [], all: [], last: 0, over: null, why: null }
  const opened = Date.now(), answer = await ask('video', { udid, ...(holder && { holder }) }, 40_000)
  v.stop = () => answer.picture.cancel()
  void (async () => {
    let held = Buffer.alloc(0)
    try {
      for await (const piece of answer.picture) {
        held = Buffer.concat([held, piece]); v.all.push(Buffer.from(piece))
        while (held.length >= 4 && held.length >= 4 + held.readUInt32BE(0)) {
          const end = 4 + held.readUInt32BE(0), kind = KINDS[held[4]] ?? `kind ${held[4]}`, body = held.subarray(5, end)
          v.counts[kind] = (v.counts[kind] ?? 0) + 1; if (kind === 'key' || kind === 'delta') v.last = Date.now(); if (kind === 'end') v.why = body.toString(); v.first ??= Date.now() - opened
          if (kind === 'meta') v.sizes.push(JSON.parse(body))
          held = held.subarray(end)
        }
      }
    } catch (e) { v.why = said(e) }
    v.over = Date.now()
  })()
  await until(20_000, () => v.counts.key || v.over); return v
}
const look = async (holder) => { const seen = await call('observe', holder ? { holder } : {}); if (seen.no) note(`observe: ${seen.no}`); return seen.content?.at(-1)?.text ?? '' }
const ref = (text, words) => text.split('\n').find((l) => l.includes(words))?.match(/\[ref=([^\]]+)\]/)?.[1]
const unlock = async () => { sh('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard'); await wait(1500) }

const holder = 'the-one-trying'
/** One part; when it breaks off, the next ones still run, and nobody has control. */
const part = async (name, run) => { console.log(`--- ${name}`); try { await run() } catch (e) { is(`${name} went through`, false, said(e)) } await call('control', { holder, seconds: 0 }) }
// The question of the worker's own lock check, word for word.
const LOCK = "dumpsys window policy 2>/dev/null | grep -E '^ *(showing|screenState)='; dumpsys trust 2>/dev/null | grep -E 'deviceLocked='; exit 0"
// What stands in front, for a part that fails: a slow machine shows "isn't responding" now and then.
const front = () => note(`in front: ${sh("dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'; dumpsys activity processes | grep -c 'mNotResponding=true'; cat /proc/loadavg").trim().split(/\s*\n\s*/).join(' | ')}`)
const timed = (line) => { const at = Date.now(), out = sh(line).trim(); return [Date.now() - at, out] }
try {
  const boot = Date.now(); let on = await call('devices::boot', { anyway: true }, 200_000); if (on.no) note(`boot: ${on.no}`)
  const up = await until(300_000, async () => (await state()) === 'Booted'); if (!is(`Android runs (${Math.round((Date.now() - boot) / 1000)} s), ${up && sh('getprop ro.build.version.release').trim()}`, !!up, on)) throw new Error('no Android')
  is('the only device adb knows is the emulator', adb('devices').trim().split('\n').slice(1).length === 1)
  // A fresh Android works for minutes, and on a busy machine nothing it shows then says anything of the worker.
  const calm = async () => { const all = []; for (let n = 0; n < 8; n++) { all.push(timed(LOCK)[0]); await wait(400) } return all.sort((x, y) => x - y) }
  const settled = await until(360_000, async () => { const all = await calm(); return all[6] < 150 && all }); note(`settled after ${Math.round((settled?.ms ?? 360_000) / 1000)} s, eight questions: ${(settled?.r ?? await calm()).join(', ')} ms`)
  if (!settled) { console.log('::error::TOO SLOW TO SAY ANYTHING: this machine, not the worker. Run it again'); worker.kill('SIGTERM'); process.exit(75) }
  await unlock(); await call('apps::launch', { bundle_id: 'com.android.settings' }); await wait(3000)

  await part('how Android answers about the lock', async () => {
    note(JSON.stringify(timed(LOCK)[1])); note(`load: ${sh('cat /proc/loadavg').trim()}`)
    for (const [what, line] of [['the whole question', LOCK], ['window policy alone', 'dumpsys window policy > /dev/null'], ['trust alone', 'dumpsys trust > /dev/null'], ['nothing but adb', 'true']]) { const all = []; for (let n = 0; n < 12; n++) { all.push(timed(line)[0]); await wait(200) } note(`${what}: ${all.join(', ')} ms`) }
    sh('logcat -c; true'); await wait(30_000); note(`and half a minute later: ${[1, 2, 3, 4, 5, 6].map(() => timed(LOCK)[0]).join(', ')} ms; load ${sh('cat /proc/loadavg').trim()}`)
  })

  await part('live video', async () => {
  let v = await watch(); is(`a whole picture comes (${v.first} ms after the call)`, v.counts.key >= 1 && v.sizes.length === 1, [v.counts, v.why])
  note(`size ${JSON.stringify(v.sizes[0])}`); is('one process of it on the emulator, which took its file away itself', running().length === 1 && files().length === 0, [running(), files()])
  const second = await watch(); is('a second viewer shares it', second.counts.key >= 1 && running().length === 1, [second.counts, running()]); await second.stop(); await wait(800); is('and its leaving ends nothing', v.over === null && running().length === 1, v.why)

  // Control, then a finger on the picture. Taking control ends the picture, and the page opens it again at once.
  const took = await call('control', { holder, seconds: 60 }); await until(4000, () => v.over); is('taking control starts the picture anew', !!v.over && !took.no, [took, v.why]); await v.stop(); await clean('after control')
  v = await watch(holder); await call('control', { holder, seconds: 60 }); const before = await look(holder), size = { width: v.sizes[0].width, height: v.sizes[0].height }, x = size.width / 2, had = v.counts.delta ?? 0
  const finger = (phase, y) => call('touch', { phase, x, y, picture: size, holder })
  const said_ = [await finger('down', size.height * 0.8)]; for (let i = 1; i <= 12; i++) { said_.push(await finger('move', size.height * (0.8 - i * 0.045))); await wait(16) } said_.push(await finger('up', size.height * 0.26)); await wait(1500)
  is('a finger drawn over the picture is taken', said_.every((s) => s.ok), said_.find((s) => !s.ok)); is('Settings moved with it', before !== '' && (await look(holder)) !== before); is(`and the picture showed it (${(v.counts.delta ?? 0) - had} more pictures)`, (v.counts.delta ?? 0) - had >= 5, v.counts)
  await call('control', { holder, seconds: 60 }); const turned = await call('rotate', { holder }), at_ = Date.now(), wide = await until(12_000, () => v.sizes.some((size) => size.width > size.height)); is(`turning gives a wide picture (${Date.now() - at_} ms), sizes: ${JSON.stringify(v.sizes.map((size) => `${size.width}x${size.height}`))}`, turned.ok && !!wide, [turned, v.why]) || front()
  await call('rotate', { holder }); await wait(2500); writeFileSync(join(R, 'stream.bin'), Buffer.concat(v.all))
  await call('control', { holder, seconds: 60 }); const times = []; for (let i = 0; i < 10; i++) { const at = Date.now(); await finger('down', size.height * 0.5); await finger('up', size.height * 0.5); times.push(Date.now() - at); await wait(150) } note(`down and up together, ten times: ${times.sort((a, b) => a - b).join(', ')} ms`)
  await call('control', { holder, seconds: 0 }); await v.stop(); await clean('after the last viewer left')

  // The lock: nothing may be seen once it is there.
  await unlock(); v = await watch(); is('open again before the lock', v.counts.key >= 1, v.why)
  // Android's own clock: when it locked, by its event log, against when the last picture came. Both clocks are set side by side first.
  const ahead = (() => { const a = Date.now(), t = Number(sh('echo $EPOCHREALTIME').trim()) * 1000, b = Date.now(); return { by: t - (a + b) / 2, unsure: (b - a) / 2 } })()
  const at = Date.now(), pressed = await call('button', { button: 'lock' }), answered = Date.now(); await until(8000, () => v.over)
  const events = sh("logcat -b events -d -v epoch -s wm_set_keyguard_shown power_screen_state | grep -v '^-' | tail -40; true").trim().split('\n').filter((l) => Number(l.trim().split(/\s+/)[0]) * 1000 - ahead.by >= at), when = events.filter((l) => /power_screen_state.*\[0|wm_set_keyguard_shown: \[\d+,1/.test(l)).map((l) => Number(l.trim().split(/\s+/)[0]) * 1000 - ahead.by).sort((a, b) => a - b)[0]
  note(`press sent at 0, answered after ${answered - at} ms; Android locked after ${Math.round(when - at)} ms (give or take ${Math.round(ahead.unsure)}); last picture after ${v.last - at} ms, end after ${v.over - at} ms`); note(JSON.stringify(events.slice(0, 6)))
  is(`no picture later than 2.8 s after Android locked (${Math.round(v.last - when)} ms)`, !pressed.no && !!v.over && v.last - when < 2800 + ahead.unsure, [pressed, v.why]); note(`it said: ${v.why}`); await clean('after the lock')
  const refused = await ask('video', { udid }, 30_000).then(() => 'a picture', said); is('and none can be opened while it is locked', refused.includes('locked'), refused); await clean('after the refusal')
  // Awake with the lock screen up, and a PIN on it.
  sh('locksettings set-pin 4826'); sh('input keyevent KEYCODE_WAKEUP'); await wait(1000); await call('button', { button: 'lock' }); await wait(1500); sh('input keyevent KEYCODE_WAKEUP'); await wait(2500)
  const locked_ = sh('dumpsys window policy | grep -E "^ *(showing|screenState)="; dumpsys trust | grep -oE "deviceLocked=[01]"').trim().split(/\s+/).join(' '); note(`with a PIN, awake: ${locked_}`)
  const still = await ask('video', { udid }, 30_000).then(async (a) => { void a.picture.cancel(); return 'a picture' }, said); is('awake with the lock screen up: no picture', locked_.includes('showing=true') && still.includes('locked'), [locked_, still])
  const read_ = await call('observe'); is('and no text of it', read_.no?.includes('locked'), read_.no ?? 'a text')
  sh('locksettings clear --old 4826'); await unlock()

  // The worker is killed in the middle, and a new one tidies up.
  await unlock(); v = await watch(); is('open again before the kill', v.counts.key >= 1, v.why); worker.kill('SIGKILL'); await wait(1500); note(`right after the kill: ${files().length} file, ${running().length} process`)
  worker = start(); const again = await until(40_000, async () => (await state()) === 'Booted'); is('a new worker finds the emulator again', !!again); await clean('after a crash and a new start', 20_000)
  await unlock(); v = await watch(); is('and the picture comes again', v.counts.key >= 1, v.why)
  // Ended in the ordinary way while somebody watches.
  worker.kill('SIGTERM'); await until(10_000, () => worker.exitCode !== null || worker.signalCode); await clean('after the worker ended while somebody watched'); worker = start(); await until(40_000, async () => (await state()) === 'Booted')

  })

  if (worker.exitCode !== null || worker.signalCode) { worker = start(); await until(40_000, async () => (await state()) === 'Booted') }
  await part('the screen as text', async () => {
  await unlock(); await call('apps::terminate', { bundle_id: 'com.android.settings' }); await call('apps::launch', { bundle_id: 'com.android.settings' }); await wait(3000); const text = await look(), net = ref(text, 'Network'); is(`Settings is read as text (${text.split('\n').length} lines)`, !!net, text.slice(0, 300)) || front()
  if (net) { const tap = await call('tap', { ref: net }); await wait(2000); const then = await look(); const went = tap.ok && then !== text && /Internet|SIM|Airplane/.test(then); if (API >= 36) is('a tap by its ref opens the page behind it', went, [tap, then.slice(0, 200)]); else note(`a tap by ref before Android 16: ${went ? 'works' : JSON.stringify(tap)}`) }
  is('no text of a screen stays on the emulator', sh('ls -a /data/local/tmp /sdcard | grep -iE "window_dump|iii-"; true').trim() === '', sh('ls -a /data/local/tmp /sdcard'))

  })

  await part('whose it is', async () => {
  // Which chat may use it: own_only_minutes is 60. A person started it, so at first none may.
  const accounts = sh(`dumpsys account | grep -oE '^ *Accounts: [0-9]+'; echo "id=$(settings get secure android_id)"`).trim(); note(`what Android says of accounts: ${JSON.stringify(accounts)}`)
  const key = { keys: ['home'] }, whose = (a) => a.no?.includes("didn't open this device")
  let a = await by('chat-a', 'key', key); is('a chat that did not open it is refused', whose(a), a)
  const before_ = await call('screenshot', { include_image: false }), old = before_.details?.media?.name; await wait(50)
  a = await by('chat-a', 'open'); is('it opens it', !a.no, a); a = await by('chat-a', 'key', { keys: ['tab'] }); is('and may use it then', a.ok, a)
  const shot = await by('chat-a', 'screenshot', { include_image: false }); is('and look', !shot.no, shot)
  a = await by('chat-a', 'media::read', { name: shot.details?.media?.name, length: 100 }); is('it reads its own picture', !a.no, a); a = await by('chat-a', 'media::read', { name: old, length: 100 }); is('and none from before', a.no?.includes('since this chat opened'), a)
  for (const fn of ['screenshot', 'observe', 'key', 'type', 'devices::shutdown']) { const b = await by('chat-b', fn, { ...key, text: 'x' }); is(`another chat gets no ${fn}`, whose(b) || b.no?.includes('in use'), b) }
  a = await by('nobody-knows', 'key', key); is('a chat nobody knows gets nothing', a.no?.includes("couldn't be looked up") || a.no?.includes('in use'), a)
  a = await by('chat-a', 'video'); is('no chat gets the video', !!a.no, a)
  const line = await ask('open::describe', { arguments: { udid } }).catch(said); is('the question says what the yes covers', line.summary?.includes("until it's closed"), line); note(line.summary)
  a = await by('chat-a', 'devices::shutdown'); is('its chat shuts it down', !a.no, a)
  a = await by('chat-a', 'key', key); is('and has it no longer', whose(a), a); await wait(1500)
  })
  if ((await state()) !== 'Shutdown') await call('devices::shutdown', {}, 60_000)
  is('it is off', (await state()) === 'Shutdown', await state())
  is('no emulator runs any more', !execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n').some((l) => /qemu-system|sdk\/emulator\/emulator/.test(l))); const left = join(R, 'data/video/try.scid'); is('and the worker has no note of a picture left', !existsSync(left), existsSync(left) && readFileSync(left, 'utf8'))
} catch (e) { is('went through', false, said(e)) }
const log = readFileSync(join(R, 'android.log'), 'utf8'); is('the worker did not panic', !log.includes('panicked'), log.match(/.*panicked.*/)?.[0])
worker.kill('SIGTERM'); console.log(failed ? `${failed} failed` : 'all good'); process.exit(failed ? 1 : 0)
