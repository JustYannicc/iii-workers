// Real engine, state, queue, session-manager, harness and ide: which commands
// run on once their chat is deleted?
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, openSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
const [bin, engine, want] = process.argv.slice(2)
const dir = mkdtempSync(`${tmpdir()}/try-`), port = 24700 + Math.floor(Math.random() * 200)
const url = `ws://127.0.0.1:${port}`
const yaml = (name, value) => (writeFileSync(`${dir}/${name}.yaml`, JSON.stringify(value)), `${dir}/${name}.yaml`)
const env = { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8', III_TELEMETRY_ENABLED: 'false' }
const kids = []
const start = (name, file, args) => {
  const log = openSync(`${dir}/${name}.log`, 'w')
  kids.push(spawn(file, args, { cwd: dir, env, stdio: ['ignore', log, log] }))
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fail = (why) => {
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.log')))
    console.log(`== ${f}\n${readFileSync(`${dir}/${f}`, 'utf8').slice(-2500)}`)
  console.error(why); kids.forEach((k) => k.kill('SIGKILL')); process.exit(1)
}
start('engine', engine, ['--config', yaml('engine', { workers: [
  { name: 'iii-worker-manager', config: { host: '127.0.0.1', port } },
  { name: 'configuration', config: { adapter: { name: 'fs', config: { directory: `${dir}/configuration` } } } },
] }), '--no-update-check'])
let ws
for (let n = 0; !ws; n++) {
  if (n > 100) fail('no engine')
  await sleep(200)
  ws = await new Promise((r) => { const w = new WebSocket(url); w.onopen = () => r(w); w.onerror = () => r(null) })
}
const waiting = new Map()
ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.type === 'invocationresult') { waiting.get(m.invocation_id)?.(m); waiting.delete(m.invocation_id) } }
const call = (function_id, data) => new Promise((done, no) => {
  const invocation_id = crypto.randomUUID()
  const over = setTimeout(() => no(new Error(`${function_id}: no answer`)), 20000)
  waiting.set(invocation_id, (m) => { clearTimeout(over); m.error ? no(new Error(`${function_id}: ${JSON.stringify(m.error)}`)) : done(m.result) })
  ws.send(JSON.stringify({ type: 'invokefunction', invocation_id, function_id, data }))
})
const until = async (what, look) => { let last; for (let n = 0; n < 120; n++) { try { const v = await look(); if (v) return v } catch (e) { last = e } await sleep(500) } fail(`${what}: ${last ?? 'never'}`) }
for (const [w, seed] of Object.entries({
  state: null,
  queue: { adapter: { name: 'builtin', config: { store_method: 'file_based', file_path: `${dir}/queue`, save_interval_ms: 1000 } } },
  'session-manager': { adapter: { name: 'fs', config: { data_dir: `${dir}/sessions` } } },
  ide: { fs: { allow_unjailed: true }, env: { inherit: true } },
  harness: { default_filesystem_root: 'off' },
})) start(w, `${bin}/${w}`, ['--url', url, ...(seed ? ['--config', yaml(w, seed)] : [])])
const session = async (title, parent) => (await call('session::create', { title, metadata: parent ? { parent_session_id: parent } : {} })).session_id
const chat = await until('session-manager', () => session('chat'))
const helper = await session('sub-agent', chat), other = await session('another chat'), kept = await session('kept')
await until('ide', () => call('shell::list', {}))
const long = { chat: 31001, helper: 31002, kept: 31003, other: 31004 }
for (const [name, owner] of [['chat', chat], ['helper', helper], ['kept', kept], ['other', other]])
  await call('shell::exec_bg', { command: 'sleep', args: [`${long[name]}`], session_id: owner })
const runs = () => Object.keys(long).filter((n) => { try { return execFileSync('pgrep', ['-xf', `sleep ${long[n]}`]).length > 0 } catch { return false } })
if (runs().length !== 4) fail(`not all started: ${runs()}`)
const gone = []
for (const request of [{ session_id: chat }, { session_id: kept, keep_jobs: true }]) {
  const op = await until('harness', () => call('harness::delete-session-tree', request))
  const done = await until('the deletion', async () => { const s = await call('harness::delete-session-tree-status', { operation_id: op.operation_id }); return s?.status !== 'deleting' && s })
  if (done.status !== 'completed') fail(JSON.stringify(done))
  gone.push(...done.deleted_session_ids)
}
await sleep(1500)
const left = runs().join(' ')
console.log(`deleted ${gone.length} chats; still running: ${left}`)
execFileSync('pkill', ['-xf', 'sleep 3100[1-4]'])
kids.forEach((k) => k.kill('SIGTERM')); await sleep(500); kids.forEach((k) => k.kill('SIGKILL'))
if (left !== want) { console.error(`expected: ${want}`); process.exit(1) }
process.exit(0)
