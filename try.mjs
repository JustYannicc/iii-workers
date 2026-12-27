// A line that goes dead without closing, against a real engine. node try.mjs <dist/index.mjs> <name>
import { spawn } from 'node:child_process'
import { mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
const [dist, name] = process.argv.slice(2)
// What a page has and Node hasn't: the event of a network that is back.
const page = new EventTarget()
for (const each of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[each] = page[each].bind(page)
const { registerWorker } = await import(dist)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const listen = (s) => new Promise((ok, no) => { s.once('error', no); s.listen(0, '127.0.0.1', () => ok(s.address().port)) })
const probe = net.createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r))
const dir = mkdtempSync(path.join(os.tmpdir(), 'dead-line-'))
writeFileSync(`${dir}/engine.yaml`, `workers:\n  - name: iii-worker-manager\n    config: { host: 127.0.0.1, port: ${port} }\n  - name: configuration\n    config: { adapter: { name: fs, config: { directory: ${dir}/c } } }\n`)
const log = openSync(`${dir}/log`, 'w')
const engine = spawn(process.env.III_ENGINE_BIN, ['--config', `${dir}/engine.yaml`, '--no-update-check'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, III_COMPOSE_DIR: dir, III_TELEMETRY_ENABLED: 'false' }, stdio: ['ignore', log, log] })
process.once('exit', () => { engine.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })
for (let n = 0; !readFileSync(`${dir}/log`, 'utf8').includes(`127.0.0.1:${port}`); n += 1) { if (n > 150) throw new Error('no engine'); await sleep(100) }
// Bytes of a dead pair go nowhere, and neither side hears of it.
const pairs = []
const line = net.createServer((a) => { const b = net.connect(port, '127.0.0.1'); const pair = { dead: false }; pairs.push(pair); for (const [x, y] of [[a, b], [b, a]]) { x.on('data', (d) => pair.dead || y.write(d)); x.on('close', () => pair.dead || y.destroy()); x.on('error', () => {}) } })
const at = await listen(line)
const quiet = () => {}; console.warn = quiet; console.debug = quiet; console.error = quiet
const sdk = registerWorker(`ws://127.0.0.1:${at}`, { reconnectionConfig: { maxDelayMs: 5000 } })
const list = (timeoutMs) => sdk.call({ function_id: 'engine::workers::list', payload: {}, timeoutMs })
sdk.registerFunction('garden::water', async () => 'watered')
await list(10_000)
await sleep(2_500) // long enough for the engine's first answer to a ping
const say = (what, value) => console.log(`${name} | ${what} | ${value}`)
const backAfter = async (kill, limit) => {
  const before = pairs.length; kill(); const t = Date.now()
  void list(limit).catch(quiet) // somebody presses something
  while (pairs.length === before && Date.now() - t < limit) await sleep(20)
  if (pairs.length === before) return `not within ${limit / 1000} s`
  await list(5_000); const replaced = Date.now() - t
  const water = await sdk.call({ function_id: 'garden::water', payload: {}, timeoutMs: 5_000 })
  return `${(replaced / 1000).toFixed(1)} s, its own function answers "${water}"`
}
const cut = () => { for (const p of pairs) p.dead = true }
say('line dead, a call goes out: works again after', await backAfter(cut, 40_000))
await sleep(2_500)
say('line dead, the network changes: works again after', await backAfter(() => { cut(); setTimeout(() => globalThis.dispatchEvent(new Event('online')), 50) }, 40_000))
const healthy = pairs.length; await sleep(36_000)
say('healthy and quiet for 36 s: connections replaced', pairs.length - healthy)
engine.kill('SIGKILL'); process.exit(0)
