// How long the first look back takes with 2,000 made-up chats of 20 to 300 messages, and what memory it needs.
import { spawn, execSync } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { createRequire } from 'node:module'
import { cpus, totalmem } from 'node:os'
const repo = process.env.TRY_REPO
const { registerWorker } = await import(createRequire(`${repo}/wrapped/package.json`).resolve('iii-sdk'))
const home = `${process.env.RUNNER_TEMP}/load`
mkdirSync(home, { recursive: true })
const port = 49734, url = `ws://127.0.0.1:${port}`
const say = (...w) => console.log('LOAD', ...w.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))))
const run = (name, cmd, args, env = {}) => {
  const child = spawn(cmd, args, { cwd: home, env: { PATH: process.env.PATH, HOME: home, III_TELEMETRY_ENABLED: 'false', RUST_LOG: 'warn', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  const log = createWriteStream(`${home}/${name}.log`, { flags: 'a' }); child.stdout.pipe(log); child.stderr.pipe(log)
  return child
}
const until = async (what, look) => { for (let n = 0; n < 240; n++) { try { const r = await look(); if (r !== undefined) return r } catch {} await new Promise((r) => setTimeout(r, 250)) } throw new Error(`never: ${what}`) }
const mb = (pid) => Object.fromEntries([...readFileSync(`/proc/${pid}/status`, 'utf8').matchAll(/(VmHWM|VmRSS):\s+(\d+)/g)].map(([, k, v]) => [k === 'VmHWM' ? 'most' : 'now', Math.round(v / 1024)]))
writeFileSync(`${home}/config.yaml`, `workers:\n  - name: iii-worker-manager\n    config:\n      host: 127.0.0.1\n      port: ${port}\n`)
const engine = run('engine', process.env.III_BIN, ['--no-update-check', '-c', `${home}/config.yaml`])
await until('engine', () => new Promise((ok, no) => { const s = connect(port, '127.0.0.1', () => { s.destroy(); ok(true) }).once('error', no) }))
let store = run('session-manager', process.env.SM_BIN, ['--url', url])
const iii = registerWorker(url, { workerName: 'load' })
const call = (function_id, payload, timeoutMs = 60_000) => iii.call({ function_id, payload, timeoutMs })
await until('session manager', () => call('session::list', { limit: 1 }))
say('machine', { cores: cpus().length, cpu: cpus()[0].model, gb: Math.round(totalmem() / 2 ** 30) })

let seed = 7
const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const words = (n) => 'made up words about nothing at all, '.repeat(Math.ceil(n / 36)).slice(0, n)
const models = [['anthropic', 'claude-opus-5-6'], ['openai-codex', 'gpt-6-astra'], ['anthropic', 'claude-sonnet-5-6'], ['google', 'gemini-3.8-flash']]
const CHATS = 2000, year = new Date().getUTCFullYear(), first = Date.UTC(year, 0, 5, 8), span = Date.now() - first
let messages = 0, written = 0
const one = async (n) => {
  const { session_id } = await call('session::create', { title: `Made-up chat ${n}` })
  const [provider, model] = models[n % 4]
  const size = 20 + Math.floor(next() * 281)
  let at = first + Math.floor((n / CHATS) * span), count = 0, turn = 0
  while (count < size) {
    await call('session::append', { session_id, entry_id: `e_idem_msg-load-${n}-${turn++}`, message: { role: 'user', timestamp: at, content: [{ type: 'text', text: words(400) }] } })
    count++
    const steps = 2 + Math.floor(next() * 10), batch = []
    for (let s = 0; s < steps && count < size; s++, count += 2) {
      at += 20_000
      const id = `call-${n}-${count}`
      batch.push({ role: 'assistant', stop_reason: 'function_call', provider, model, timestamp: at, usage: { input: 9000, output: 300, cost_usd: 0.01 }, content: [{ type: 'text', text: words(200) }, { type: 'function_call', id, function_id: 'shell::exec', arguments: { command: words(200) } }] })
      batch.push({ role: 'function_result', function_call_id: id, function_id: 'shell::exec', timestamp: at + 4_000, content: [{ type: 'text', text: words(500 + Math.floor(next() * 6000)) }] })
    }
    at += 30_000
    batch.push({ role: 'assistant', stop_reason: 'end', provider, model, timestamp: at, usage: { input: 9000, output: 600, cost_usd: 0.02 }, content: [{ type: 'text', text: words(1200) }] })
    count++
    await call('session::append-many', { session_id, messages: batch })
    at += 120_000
  }
  messages += count; written++
}
let t = Date.now(), n = 0
await Promise.all(Array.from({ length: 24 }, async () => { while (n < CHATS) await one(n++) }))
say('written', { chats: written, messages, seconds: Math.round((Date.now() - t) / 1000), disk: execSync(`du -sm ${home} | cut -f1`).toString().trim() + ' MB' })

const restart = async (cold) => {
  store.kill(); await new Promise((r) => store.once('exit', r))
  if (cold) execSync('sync; echo 3 | sudo tee /proc/sys/vm/drop_caches > /dev/null')
  store = run('session-manager', process.env.SM_BIN, ['--url', url])
  await until('session manager again', () => call('session::list', { limit: 1 }))
}
const look = async (name) => {
  const worker = run('wrapped', 'node', [`${repo}/wrapped/dist/bundle/index.mjs`], { III_URL: url })
  await until('wrapped', () => call('wrapped::report', { year: year - 1 }))
  await new Promise((r) => setTimeout(r, 1_000))
  const before = mb(worker.pid)
  for (const which of ['first', 'second']) {
    t = Date.now()
    const { report, unread_chats } = await call('wrapped::report', { year, time_zone: 'Europe/Zurich' }, 600_000)
    say(name, which, { seconds: (Date.now() - t) / 1000, prompts: report.prompts, unread_chats, worker_mb_before: before.now, worker_mb: mb(worker.pid), store_mb: mb(store.pid) })
  }
  worker.kill(); await new Promise((r) => worker.once('exit', r))
}
await restart(true); await look('cold disk')
await look('warm disk')
// What one chat costs, and whether reading more of them at once would help.
const ids = []; let cursor
do { const p = await call('session::list', { kinds: ['user'], limit: 500, ...(cursor ? { cursor } : {}) }); ids.push(...p.sessions.map((s) => s.session_id)); cursor = p.next_cursor } while (cursor)
for (const atOnce of [1, 6, 16, 32]) {
  const some = ids.slice(0, atOnce === 1 ? 200 : 2000); let i = 0; t = Date.now()
  await Promise.all(Array.from({ length: atOnce }, async () => { while (i < some.length) await call('session::messages', { session_id: some[i++], roles: ['user', 'assistant', 'custom'], content: 'usage', limit: 500 }) }))
  say('reading', { at_once: atOnce, chats: some.length, ms_per_chat: (Date.now() - t) / some.length })
}
await iii.shutdown(); store.kill(); engine.kill(); process.exit(0)
