// One streaming reply, followed by an old client and by two new ones on the same chat. Made-up data, scratch engine.
//   node stream.mjs ENGINE_BIN SESSION_MANAGER_BIN SDK_ENTRY
import { spawn } from 'node:child_process'
import { mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
const [engineBin, smBin, sdk] = process.argv.slice(2)
const { registerWorker } = await import(sdk)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)))
const dir = mkdtempSync(path.join(tmpdir(), 'n46-'))
const kids = []
const start = (name, bin, args) => { const log = openSync(`${dir}/${name}.log`, 'w'); kids.push(spawn(bin, args, { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, III_COMPOSE_DIR: dir, III_TELEMETRY_ENABLED: 'false' }, stdio: ['ignore', log, log] })) }
process.once('exit', () => { for (const k of kids) k.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })
const probe = net.createServer(); const port = await listen(probe); probe.close()
writeFileSync(`${dir}/engine.yaml`, `workers:\n  - name: iii-worker-manager\n    config:\n      host: 127.0.0.1\n      port: ${port}\n  - name: configuration\n    config:\n      adapter:\n        name: fs\n        config:\n          directory: ${dir}/configuration\n`)
writeFileSync(`${dir}/sm.yaml`, `adapter:\n  name: fs\n  config:\n    data_dir: ${dir}/sessions\n`)
start('engine', engineBin, ['--config', `${dir}/engine.yaml`, '--no-update-check']); await sleep(1500)
start('sm', smBin, ['--url', `ws://127.0.0.1:${port}`, '--config', `${dir}/sm.yaml`])
const options = (workerName) => ({ workerName, otel: { enabled: false } })
const call = (worker) => (function_id, payload) => worker.trigger({ function_id, payload, timeoutMs: 60_000 })
const w = call(registerWorker(`ws://127.0.0.1:${port}`, options('writer')))
for (let i = 0; ; i++) { try { await w('session::list', { limit: 1 }); break } catch (e) { if (i > 60) { console.log(readFileSync(`${dir}/sm.log`, 'utf8').slice(-1500)); throw e } await sleep(150) } }

const words = 'the console reads a message and shows what changed 👋🏽 in this file before it asks — whether the worker should run the tests for every case'.split(' ')
let n = 7; const rnd = () => (n = (n * 48271) % 2147483647) / 2147483647
const text = (len) => { let s = ''; while (s.length < len) s += words[Math.floor(rnd() * words.length)] + (rnd() < 0.09 ? '.\n' : ' '); return s }
const chat = (await w('session::create', { title: 'made up', metadata: { model: 'made-up-model-1', provider: 'made-upxx', thinking_level: 'high', cwd: '/work/made-up/project-1', project_id: 'proj_1', title_source: 'model' } })).session_id

/** A client with its own connection and its own count of what it is sent. */
async function client(name, pieces, lose = -1) {
  const me = { name, bytes: 0, last: Date.now(), whole: 0, pieces: 0, reads: 0, held: null, wrong: 0 }
  const counter = net.createServer((c) => { const u = net.connect(port, '127.0.0.1'); c.pipe(u); u.on('data', (d) => { me.bytes += d.length; me.last = Date.now(); c.write(d) }); const end = () => { c.destroy(); u.destroy() }; for (const s of [c, u]) { s.on('close', end); s.on('error', end) } })
  const worker = registerWorker(`ws://127.0.0.1:${await listen(counter)}`, options(name)); const ask = call(worker)
  const on = (id, source, fn) => { worker.registerFunction(id, async (envelope) => { fn(envelope.output); return null }); return worker.observe({ ...source, capture: ['output'] }, id) }
  const mine = { 'input.session_id': { $eq: chat } }
  on(`${name}::updated`, { function_id: 'session::on-message-updated', filters: pieces ? { ...mine, 'input.message.streaming': { $ne: true } } : mine }, (e) => { me.whole++; if (e.revision > (me.held?.revision ?? -1)) me.held = { revision: e.revision, content: e.message.content }; me.final = e.message.streaming !== true })
  let reading = null
  const take = (e) => {
    if (me.held && e.revision <= me.held.revision) return
    if (e.after !== undefined && e.after !== me.held?.revision) {
      // Missed something, or came in the middle: read it once, hold back what comes meanwhile.
      if (reading) return void reading.push(e)
      reading = [e]; me.reads++
      return void ask('session::get-message', { session_id: chat, entry_id: e.entry_id }).then(({ entry }) => { me.held = { revision: entry.revision, content: entry.message.content }; const later = reading; reading = null; for (const l of later) take(l) })
    }
    const content = structuredClone(me.held?.content ?? [])
    for (const c of e.changes) { if (c.block) content[c.index] = c.block; else { if (content[c.index].text.length !== c.at) me.wrong++; content[c.index].text += c.append } }
    content.length = e.blocks; me.held = { revision: e.revision, content }
  }
  if (pieces) on(`${name}::streamed`, { function_id: 'session::on-message-streamed', filters: mine }, (e) => { if (++me.pieces !== lose) take(e) })
  return me
}
const clients = [await client('old', false), await client('new-1', true), await client('new-2-loses-one', true, 40)]
await sleep(1200)
const idle = async () => { do await sleep(50); while (clients.some((c) => Date.now() - c.last < 400)) }
const origin = { turn_id: 't_0123456789abcdef' }
const says = (c, text) => c.held?.content.length === 1 && c.held.content[0].type === 'text' && c.held.content[0].text === text
let failed = false
for (const len of [1_400, 8_000, 30_000]) {
  await idle(); for (const c of clients) Object.assign(c, { bytes: 0, whole: 0, pieces: 0, reads: 0, held: null, wrong: 0, final: false })
  const full = text(len)
  const { entry_id } = await w('session::append', { session_id: chat, message: { role: 'assistant', content: [], stop_reason: 'end', streaming: true, model: 'made-up-model-1', provider: 'made-upxx', timestamp: Date.now() }, origin })
  const chars = [...full]; let writes = 0, middle
  for (let at = 48; at < chars.length + 48; at += 48) { const end = at >= chars.length
    // Checked once against the pieces alone, before the last write brings everything.
    if (end) { await idle(); middle = clients.map((c) => says(c, chars.slice(0, at - 48).join(''))) }
    await w('session::update-message', { session_id: chat, entry_id, content: [{ type: 'text', text: chars.slice(0, at).join('') }], ...(end ? { stop_reason: 'end', usage: { input: 1200, output: 300 } } : { streaming: true }), origin }); writes++ }
  await idle()
  console.log(`\n${len.toLocaleString('en')} characters, ${writes} writes`)
  for (const [i, c] of clients.entries()) { const right = says(c, full); if (!right || !middle[i] || !c.final || c.wrong) failed = true
    console.log(`  ${c.name.padEnd(17)}${String(c.bytes).padStart(10)} B  whole ${String(c.whole).padStart(3)}  pieces ${String(c.pieces).padStart(3)}  reads ${c.reads}  same text while streaming: ${middle[i]}  at the end: ${right}  wrong places: ${c.wrong}`) }
}

// A client that was away: everything anew as today, or only what changed.
for (let i = 0; i < 400; i += 40) await Promise.all(Array.from({ length: 40 }, (_, k) => w('session::create', { title: `Made up chat ${i + k}`, description: text(80), metadata: { project_id: 'proj_1', model: 'made-up-model-1' } })))
const back = registerWorker(`ws://127.0.0.1:${port}`, options('back')); const ask = call(back)
const size = (answer) => JSON.stringify(answer).length
try {
  const first = await ask('session::changes', {}); const list = await ask('session::list', { limit: 200, order: 'updated_desc', archived: 'exclude', include_changes_cursor: true })
  const none = await ask('session::changes', { since: list.changes_cursor, limit: 200 })
  const three = list.sessions.slice(0, 3).map((c) => c.session_id)
  for (const session_id of three) await w('session::set-status', { session_id, status: 'working' })
  await w('session::delete', { session_id: list.sessions[5].session_id })
  const some = await ask('session::changes', { since: none.cursor, limit: 200 })
  console.log(`\nback after a break: the list ${size(list)} B, nothing changed ${size(none)} B, three changed and one deleted ${size(some)} B`)
  if (!first.reset || none.reset || none.sessions.length || some.sessions.map((c) => c.session_id).join() !== three.join() || some.sessions.some((c) => c.status !== 'working') || some.deleted.length !== 1) { failed = true; console.log('WRONG', JSON.stringify({ first, none, some }).slice(0, 1500)) }
} catch (e) { console.log('session::changes:', String(e.message ?? e).slice(0, 200)); failed = true }
process.exit(failed ? 1 : 0)
