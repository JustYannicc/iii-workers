// Opens the worktree worker's page in the real console and a real browser, once built with the new
// useWorkerLive and once with main's. Only the engine is made up: it answers over the page's own socket.
//   node try.mjs REPO PAGES [chromium|webkit|firefox]      PAGES holds new.js, main.js, styles.css
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [root, pages, engineName = 'chromium'] = process.argv.slice(2)
const web = resolve(root, 'ade/web')
const playwright = createRequire(resolve(web, 'package.json'))('@playwright/test')
const probe = createServer()
await new Promise((done) => probe.listen(0, '127.0.0.1', done))
const port = probe.address().port
await new Promise((done) => probe.close(done))
const url = `http://127.0.0.1:${port}`
const vite = spawn(process.execPath, [resolve(web, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: web, stdio: 'ignore', env: { ...process.env, III_ENGINE_URL: 'ws://127.0.0.1:9', III_CONSOLE_URL: 'http://127.0.0.1:9' },
})
const PAGE = '#/worker/worktree/worktree'
let wrong = 0

async function open(browser, build) {
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.route('**/runtime', (route) => route.fulfill({ json: { namespace: 'project' } }))
  for (const [asset, file, contentType] of [['page.js', `${build}.js`, 'text/javascript'], ['styles.css', 'styles.css', 'text/css']]) {
    const body = await readFile(resolve(pages, file))
    await page.route(`**/ui/worktree/${asset}*`, (route) => route.fulfill({ body, contentType }))
  }
  // The number of worktrees stands for the state of the data: the page shows it as "N managed".
  const engine = { version: 5, delay: 50, fail: null, reads: 0, running: 0, most: 0, observers: new Map(), socket: null }
  const row = (n) => ({ worktree_id: `wt_${n}`, repo_path: '/work/garden', path: `/work/garden-${n}`, branch: `topic-${n}`, lifecycle: 'active', status: null })
  await page.routeWebSocket('**/ws', (socket) => {
    engine.socket = socket
    engine.observers.clear()
    const send = (frame) => { try { socket.send(JSON.stringify(frame)) } catch {} }
    socket.onMessage(async (raw) => {
      const f = JSON.parse(String(raw))
      if (f.type === 'registerfunction') return send({ type: 'functionregistered', id: f.id, namespace: f.namespace ?? 'project', revision: 0, local_dispatch: false, observers: [] })
      if (f.type === 'observe') {
        send({ type: 'observeresult', id: f.id, state: 'active' })
        if (f.source.function_id.startsWith('worktree::on-')) engine.observers.set(f.source.function_id, (data) =>
          send({ type: 'invokefunction', invocation_id: randomUUID(), function_id: f.target.function_id, activation: { observer_id: f.id }, data }))
        if (f.source.function_id === 'ade::ui::on-assets-changed') send({ type: 'invokefunction', invocation_id: randomUUID(), function_id: f.target.function_id, activation: { observer_id: f.id },
          data: { op: 'sync', assets: [{ path: 'worktree/styles.css', kind: 'style', hash: 'c' }, { path: 'worktree/page.js', kind: 'script', hash: build }] } })
        return
      }
      if (f.type !== 'invokefunction') return
      const answer = (result, error) => send({ type: 'invocationresult', invocation_id: f.invocation_id, function_id: f.function_id, ...(error ? { error } : { result }) })
      if (f.function_id === 'engine::workers::register') {
        send({ type: 'workerregistered', worker_id: randomUUID(), features: ['observe.v1', 'observe.v2', 'local-dispatch.v1'] })
        return
      }
      if (f.function_id === 'worktree::list') {
        const { version, fail } = engine
        engine.reads++
        engine.most = Math.max(engine.most, ++engine.running)
        await sleep(engine.delay)
        engine.running--
        return fail ? answer(null, fail) : answer({ worktrees: Array.from({ length: version }, (_, n) => row(n)) })
      }
      if (f.function_id === 'configuration::get' || f.function_id === 'configuration::schema') return answer(null, { code: 'NOT_FOUND', message: 'not found' })
      if (f.function_id === 'ade::ui-manifest') return answer({ warnings: [], disabled: false })
      if (f.function_id === 'engine::functions::list') return answer({ functions: [] })
      if (f.function_id === 'harness::sessions::list') return answer({ sessions: [] })
      answer({})
    })
  })
  const event = () => engine.observers.get('worktree::on-created')?.({})
  /** Everything the page has shown since, one entry per change. */
  const watch = () => page.evaluate(() => {
    const read = () => /(\d+|\.\.\.) managed/.exec(document.body.innerText)?.[0] ?? null
    window.__shown = [read()]
    window.__watch?.disconnect()
    window.__watch = new MutationObserver(() => { const now = read(); if (now !== window.__shown.at(-1)) window.__shown.push(now) })
    window.__watch.observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const shown = () => page.evaluate(() => window.__shown)
  const has = (text, timeout = 8000) => page.getByText(text, { exact: false }).first().waitFor({ timeout }).then(() => true, () => false)
  const count = (from) => engine.reads - from
  return { page, engine, errors, event, watch, shown, has, count }
}

async function run(browser, build) {
  const strict = build === 'new'
  const say = (what, value, ok) => {
    const bad = strict && !ok
    if (bad) wrong++
    console.log(`${build.padEnd(5)}${bad ? 'WRONG ' : '      '}${what.padEnd(58)}${value}`)
  }
  const { page, engine, errors, event, watch, shown, has, count } = await open(browser, build)
  await page.goto(`${url}/${PAGE}`)
  say('the page opens and shows its list', await has('5 managed', 40_000), await has('5 managed'))
  say('  and says that it is live', engine.observers.size === 6, engine.observers.size === 6)
  await sleep(500)

  // An event every 200 ms, reads of 300 ms, 10 seconds.
  engine.delay = 300
  await watch()
  let from = engine.reads
  const end = Date.now() + 10_000
  while (Date.now() < end) { engine.version = engine.version >= 40 ? 6 : engine.version + 1; event(); await sleep(200) }
  const steady = (await shown()).length - 1
  say('steady events for 10 s: reads', count(from), count(from) < 45)
  say('  new data shown', `${steady} times`, steady >= 15)
  say('  the end state is shown', await has(`${engine.version} managed`), await has(`${engine.version} managed`))
  await sleep(1000)

  // Twenty at once.
  from = engine.reads
  engine.most = 0
  engine.version = 50
  for (let i = 0; i < 20; i++) event()
  const burst = await has('50 managed')
  await sleep(1000)
  say('20 events at once: reads / at the same time', `${count(from)} / ${engine.most}`, count(from) <= 2 && engine.most <= 2)
  say('  the end state is shown', burst, burst)

  // Away and back, with a slow read.
  const leave = async () => { await page.evaluate(() => { location.hash = '#/traces' }); await page.getByText('managed').first().waitFor({ state: 'detached' }) }
  const back = () => page.evaluate((hash) => { location.hash = hash }, PAGE)
  await leave()
  engine.version = 7
  engine.delay = 1500
  let at = Date.now()
  await back()
  const first = await Promise.race([has('50 managed', 5000).then((yes) => yes && 'the last list'), has('7 managed', 5000).then((yes) => yes && 'the new list')])
  say('coming back, a read of 1.5 s: shown first', `${first} after ${Date.now() - at} ms`, first === 'the last list')
  const updating = await has('Updating', 300)
  say('  marked as "Updating" until it is read', updating, updating)
  say('  then the new list', await has('7 managed'), await has('7 managed'))

  // A read that reaches nobody, then one that is refused.
  engine.delay = 50
  engine.fail = { code: 'TIMEOUT', message: 'the worker did not answer' }
  event()
  const kept = (await has('could not update', 5000)) && (await has('7 managed', 100))
  say('the worker is away: the list stays, with a notice', kept, kept)
  engine.fail = null
  engine.version = 8
  at = Date.now()
  const again = await has('8 managed', 12_000)
  say('  it is back: read again without an event', again ? `after ${Date.now() - at} ms` : 'no', again)
  engine.fail = { code: 'FORBIDDEN', message: 'not allowed' }
  event()
  const refused = await has('failed to load worktrees', 5000)
  say('a refused read takes the list away', refused, refused)
  engine.delay = 800
  await leave()
  await back()
  const secret = await has('8 managed', 600)
  say('  also on the next visit', !secret, !secret)
  engine.fail = null
  engine.delay = 50
  await sleep(1000)
  await page.getByRole('button', { name: 'refresh', exact: true }).click()
  await has('8 managed')

  // The connection breaks; what happened meanwhile reached no observer.
  await sleep(500)
  from = engine.reads
  engine.version = 9
  await engine.socket.close({ code: 1011, reason: 'gone' })
  const caught = await has('9 managed', 15_000)
  await sleep(1500)
  say('after a lost connection it shows what it missed', caught, caught)
  say('  reads for that', count(from), count(from) >= 1 && count(from) <= 2)
  say('no error on the page', errors.length === 0 ? 'none' : errors[0].slice(0, 120), errors.length === 0)
  await page.context().close()
}

let browser
try {
  for (let i = 0; ; i++) { try { if ((await fetch(url)).ok) break } catch {} if (i > 240) throw new Error('Vite did not start'); await sleep(250) }
  browser = await playwright[engineName].launch({ headless: true })
  console.log(`${engineName} ${browser.version()}`)
  for (const build of ['new', 'main']) await run(browser, build)
  console.log(wrong ? `${wrong} wrong with the new hook` : 'all as wanted with the new hook')
} finally {
  await browser?.close()
  vite.kill()
}
process.exit(wrong ? 1 : 0)
