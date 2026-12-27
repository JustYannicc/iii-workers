// The saved chat list in a real browser, on a real engine with iii's released workers.
// node try-list.mjs <ade/web with node_modules> <old ade> <new ade> [rounds]; needs heavy-slot in front.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
const [web, oldAde, newAde, roundsText = '8'] = process.argv.slice(2)
const { chromium } = createRequire(path.join(web, 'package.json'))('@playwright/test')
const sdkDir = path.join(web, 'node_modules/iii-browser-sdk')
const entry = JSON.parse(readFileSync(path.join(sdkDir, 'package.json'))).exports['.'].import
const { registerWorker } = await import(path.join(sdkDir, entry.default ?? entry))
const here = import.meta.dirname, BIN = process.env.TRY_BIN ?? `${here}/bin`
const ENGINE = process.env.III_ENGINE_BIN ?? `${os.homedir()}/.cache/iii-workers/iii/0.28.0/iii`
const pics = process.env.TRY_PICS ?? `${here}/pics`; mkdirSync(pics, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const listen = (s, port = 0) => new Promise((ok, no) => { s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s.address().port)) })
// All at once, held until each has its own: asked for one by one, two projects could get the same.
const held = await Promise.all(Array.from({ length: 6 }, async () => { const s = net.createServer(); return [await listen(s), s] }))
await Promise.all(held.map(([, s]) => new Promise((r) => s.close(r))))
const ports = held.map(([p]) => p)
const root = mkdtempSync(path.join(os.tmpdir(), 'saved-list-')), kids = new Set()
process.once('exit', () => { for (const k of kids) k.kill('SIGKILL'); rmSync(root, { recursive: true, force: true, maxRetries: 5 }) })
const until = async (what, check, ms = 20_000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { if (await check()) return } catch (e) { last = e } await sleep(50) } throw new Error(`waited for ${what}: ${last?.message ?? ''}`) }
const tell = () => { for (const p of ['one', 'two', 'before']) for (const n of ['engine', 'ade', 'session-manager']) try { console.log(`--- ${p}/${n}\n${readFileSync(path.join(root, p, `${n}.log`), 'utf8').split('\n').slice(-12).join('\n')}`) } catch {} }
const run = (dir, name, bin, args) => { const log = openSync(path.join(dir, `${name}.log`), 'w'); const k = spawn(bin, args, { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, III_COMPOSE_DIR: dir, III_TELEMETRY_ENABLED: 'false', III_CONSOLE_ONBOARDING_AUTO_OPEN: 'false' }, stdio: ['ignore', log, log] }); kids.add(k); return k }
// One project: an engine, the workers and an ADE, each with its own folder.
const project = async (name, titles, ade) => {
  const dir = path.join(root, name); mkdirSync(dir)
  const engine = ports.pop(), port = ports.pop(), url = `ws://127.0.0.1:${engine}`
  writeFileSync(`${dir}/engine.yaml`, `workers:\n  - name: iii-worker-manager\n    config: { host: 127.0.0.1, port: ${engine} }\n  - name: configuration\n    config: { adapter: { name: fs, config: { directory: ${dir}/c } } }\n`)
  writeFileSync(`${dir}/ade.yaml`, `http_port: ${port}\nhttp_host: 127.0.0.1\ndata_dir: ${dir}/ade\n`)
  run(dir, 'engine', ENGINE, ['--config', `${dir}/engine.yaml`, '--no-update-check'])
  await until('the engine', () => readFileSync(`${dir}/engine.log`, 'utf8').includes(`127.0.0.1:${engine}`))
  for (const w of ['state', 'session-manager']) run(dir, w, `${BIN}/x-${w}/${w}`, ['--url', url])
  run(dir, 'ade', ade, ['--url', url, '--config', `${dir}/ade.yaml`])
  const sdk = registerWorker(url)
  const call = (function_id, payload) => (sdk.call ?? sdk.trigger).call(sdk, { function_id, payload, timeoutMs: 15_000 })
  await until('session-manager', async () => Boolean(await call('session::list', { limit: 1 })))
  await until('the ade', async () => (await fetch(`http://127.0.0.1:${port}/`)).ok)
  const ids = {}
  await Promise.all(titles.map(async (title) => { const { session_id } = await call('session::create', { title }); ids[title] = session_id; await call('session::append', { session_id, message: { role: 'user', content: [{ type: 'text', text: `PRIVATE text of ${title}` }], timestamp: Date.now() } }) }))
  return { port, call, ids }
}
// The address the browser knows. Who answers there, and how fast the engine's socket is, can change.
const address = async (to, ms = 0) => {
  const state = { to, holdSocket: 0 }, open = new Set()
  const later = (from, on) => { from.on('data', (d) => ms ? setTimeout(() => on.destroyed || on.write(d), ms) : on.write(d)); from.on('close', () => setTimeout(() => on.destroy(), ms)) }
  const server = net.createServer((a) => {
    open.add(a); a.on('close', () => open.delete(a)); a.on('error', () => {})
    a.once('data', async (first) => {
      const isEngine = /^GET \/ws[? ]/.test(first.toString('latin1'))
      if (isEngine && state.holdSocket) await sleep(state.holdSocket)
      const b = net.connect(isEngine && state.engineTo ? state.engineTo : state.to, '127.0.0.1'); b.on('error', () => a.destroy()); if (ms) { a.setNoDelay(true); b.setNoDelay(true); await sleep(ms) } b.write(first); later(a, b); later(b, a)
    })
  })
  const cut = () => { for (const s of open) s.destroy() }
  return { state, port: await listen(server), cut, takeOver: (next) => { state.to = next; cut() } }
}
let bad = 0
const check = (what, ok, more = '') => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'BAD '} ${what} ${more}`) }
const browser = await chromium.launch()
try {
  const garden = Array.from({ length: 60 }, (_, n) => `Garden ${n}`)
  const [one, two, before] = await Promise.all([project('one', garden, newAde), project('two', ['Kitchen 1', 'Kitchen 2'], newAde), project('before', garden, oldAde)])
  const at = await address(one.port), url = `http://127.0.0.1:${at.port}/`
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const errors = []
  const tab = async () => { const p = await context.newPage(); p.on('pageerror', (e) => errors.push(e.message)); return p }
  const page = await tab()
  const rows = (p) => p.locator('[data-conversation-id]'), note = (p) => p.getByText(/^saved( \d+\w+)?$/)
  const listed = async (p) => { await rows(p).first().waitFor({ timeout: 20_000 }); await note(p).waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {}) }
  const answered = (p) => until('the engine\'s answer', async () => (await rows(p).count()) > 0 && (await note(p).count()) === 0)
  await page.goto(url); await listed(page); await sleep(1_500)
  const stored = await page.evaluate(async () => { const db = await new Promise((r) => { const q = indexedDB.open('iii-ade-saved-copy'); q.onsuccess = () => r(q.result) }); const all = await new Promise((r) => { const q = db.transaction('values').objectStore('values').getAll(); q.onsuccess = () => r(q.result) }); db.close(); return JSON.stringify(all) })
  check('titles are saved, no message text', stored.includes('Garden 1') && !stored.includes('PRIVATE'), `${stored.length} characters`)

  at.state.holdSocket = 3_000
  await page.reload(); await note(page).waitFor({ timeout: 2_500 })
  check('a slow engine: the saved list is there and says so', (await rows(page).count()) > 5)
  check('nothing on it but opening', (await page.locator('[data-conversation-id] [aria-label^="more actions"], [data-conversation-id] [aria-label^="pin "]').count()) === 0)
  const y = (await rows(page).first().boundingBox()).y
  await page.screenshot({ path: `${pics}/saved.png` })
  await rows(page).nth(1).click({ position: { x: 40, y: 8 } })
  await answered(page)
  check('no row moves when the answer comes', Math.abs((await rows(page).first().boundingBox()).y - y) < 1)
  check('the engine\'s list is the full one again', (await page.locator('[data-conversation-id] [aria-label^="more actions"]').count()) > 5)
  await page.screenshot({ path: `${pics}/answered.png` })

  at.state.holdSocket = 0
  const second = await tab(); await second.goto(url); await listed(second)
  await one.call('session::delete', { session_id: one.ids['Garden 7'] }); await sleep(2_500)
  at.state.holdSocket = 3_000
  await page.reload(); await note(page).waitFor({ timeout: 2_500 })
  check('a deleted chat is gone from the copy, two tabs open', !(await page.locator('nav, aside, body').first().innerText()).includes('Garden 7\n'))
  await second.close(); await answered(page)

  const who = (p) => p.evaluate(() => new Promise((ok) => { const w = new WebSocket(`ws://${location.host}/ws/copy-id`); w.onmessage = (e) => ok(e.data.slice(0, 8)); w.onerror = () => ok(null) }))
  const shows = (p) => p.evaluate(() => document.body.innerText)
  const first = await who(page)
  at.takeOver(two.port)
  await page.reload(); await sleep(2_000)
  const seen = await page.evaluate(() => document.body.innerText)
  const other = await who(page)
  check('another project behind the address has another id', Boolean(first && other) && first !== other, `${first} ${other}`)
  check('another project behind the address: nothing of the first', !seen.includes('Garden'))
  await answered(page); await sleep(2_500); at.takeOver(one.port)
  await page.reload(); await sleep(2_000)
  check('and back: nothing of the second', !(await page.evaluate(() => document.body.innerText)).includes('Kitchen'))
  await answered(page); await sleep(2_500)

  // Another project takes over under an open page.
  at.state.holdSocket = 0; at.takeOver(two.port); await sleep(8_000)
  console.log('     the open page shows', JSON.stringify((await page.evaluate(() => document.body.innerText)).match(/Kitchen \d|Garden \d+/g)?.slice(0, 4)))
  at.takeOver(one.port)
  at.state.holdSocket = 3_000; await page.goto(url); await sleep(2_000)
  check('taken over under an open page: nothing of the second is saved', !(await page.evaluate(() => document.body.innerText)).includes('Kitchen'))

  // The three moments in which two connections of a page reach two projects.
  const fresh = async () => { at.state.engineTo = undefined; at.state.holdSocket = 0; at.takeOver(one.port); await page.goto('about:blank'); await page.goto(url); await answered(page); await sleep(4_000) }
  await fresh(); check('the first project is saved again', (await page.evaluate(async () => { const db = await new Promise((r) => { const q = indexedDB.open('iii-ade-saved-copy'); q.onsuccess = () => r(q.result) }); const all = await new Promise((r) => { const q = db.transaction('values').objectStore('values').getAll(); q.onsuccess = () => r(q.result) }); db.close(); return JSON.stringify(all) })).includes('Garden 1'))
  at.state.to = two.port; at.state.holdSocket = 3_000 // open connections to the first one live on
  await page.reload(); await sleep(2_000)
  check('old connections live on: nothing of the first before the engine answers', !(await shows(page)).includes('Garden'))
  await answered(page); await sleep(4_000); await fresh()
  at.state.holdSocket = 8_000; await page.reload(); await note(page).waitFor({ timeout: 2_500 })
  const there = (await shows(page)).includes('Garden'); at.takeOver(two.port); await sleep(4_000)
  check('taken over while the saved list is on screen: it goes before the new engine answers', there && !(await shows(page)).includes('Garden') && !(await shows(page)).includes('Kitchen'))
  await fresh()
  at.state.engineTo = two.port; at.state.holdSocket = 500 // the id is the first one's, the list the second one's
  await page.reload(); await until('the second list', async () => (await shows(page)).includes('Kitchen')); await sleep(4_000)
  at.state.engineTo = undefined; at.state.holdSocket = 3_000; at.takeOver(one.port); await page.goto('about:blank'); await page.goto(url); await sleep(2_000)
  const back = await shows(page)
  check('taken over between the id and the list: the second one\'s list is not saved under the first', back.includes('Garden') && !back.includes('Kitchen'))

  const phone = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true }); const small = await phone.newPage()
  at.state.holdSocket = 0; await small.goto(url); await sleep(3_000); at.state.holdSocket = 3_000; await small.reload(); await sleep(1_800); await small.screenshot({ path: `${pics}/phone.png` }); await phone.close()
  check('no errors in the page', errors.length === 0, errors.slice(0, 3).join(' | '))

  // Before and after, taking turns, both behind the same kind of line.
  const mark = () => { const look = () => { if (window.__frame === undefined && document.querySelector('#root')?.childElementCount) window.__frame = performance.now(); if (window.__rows === undefined && document.querySelectorAll('[data-conversation-id]').length >= 8) window.__rows = performance.now(); requestAnimationFrame(look) }; requestAnimationFrame(look) }
  for (const ms of [0, 50]) {
    const sides = await Promise.all([['before', before.port], ['after', one.port]].map(async ([name, to]) => { const line = await address(to, ms); const c = await browser.newContext({ viewport: { width: 1280, height: 900 } }); await c.addInitScript(mark); const p = await c.newPage(); await p.goto(`http://127.0.0.1:${line.port}/`); await p.waitForFunction(() => window.__rows !== undefined, undefined, { timeout: 30_000 }); await sleep(3_000); return { name, p, rows: [], wait: [] } }))
    for (let n = 0; n < Number(roundsText); n += 1) for (const side of n % 2 ? sides : sides.toReversed()) { await side.p.reload(); await side.p.waitForFunction(() => window.__rows !== undefined, undefined, { timeout: 30_000 }); const [frame, rows] = await side.p.evaluate(() => [window.__frame, window.__rows]); side.rows.push(Math.round(rows)); side.wait.push(Math.round(rows - frame)); await sleep(300) }
    const say = (all) => { const x = all.toSorted((a, b) => a - b); return `fastest ${x[0]} middle ${x[Math.floor(x.length / 2)]}` }
    for (const { name, p, rows, wait } of sides) { console.log(`list on screen | ${ms} ms each way | ${name} | from the reload: ${say(rows)} | after iii's frame: ${say(wait)} | ${wait.join('/')}`); await p.context().close() }
  }
} catch (error) { bad += 1; console.log('BAD ', error.message); tell()
} finally { await browser.close(); console.log('load', os.loadavg().map((n) => Math.round(n)).join(' '), 'bad', bad) }
process.exit(bad ? 1 : 0)
