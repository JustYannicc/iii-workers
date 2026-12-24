// Starts and stops the engine and the workers, sets the clock, and plays the model.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { registerWorker } from 'iii-sdk'

export const ROOT = process.env.TRY_ROOT
const BIN = process.env.TRY_BIN
const ENGINE = process.env.III_ENGINE_BIN
export const DATA = path.join(ROOT, 'chats')
export const LOGS = path.join(ROOT, 'logs')
const URL = 'ws://127.0.0.1:49134'
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export async function until(what, check, ms = 30_000, every = 100) {
  const end = performance.now() + ms
  let last
  while (performance.now() < end) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      last = error
    }
    await sleep(every)
  }
  throw new Error(`waited ${ms / 1000} s for ${what}${last ? `: ${last.message}` : ''}`)
}

export function setClock(ms) {
  execFileSync('sudo', ['date', '-u', '-s', `@${(ms / 1000).toFixed(3)}`], { stdio: 'ignore' })
  console.log(`   the clock is ${new Date().toISOString()}`)
}

/** The clock as it was before the try, plus the time that went by. */
const begun = { wall: Date.now(), mono: performance.now() }
export const clockBack = () => setClock(begun.wall + performance.now() - begun.mono)

const running = new Map()
const seeds = {
  'session-manager': { adapter: { name: 'fs', config: { data_dir: DATA } } },
  'context-manager': { lease_dir: path.join(ROOT, 'leases') },
  queue: { adapter: { name: 'builtin', config: { store_method: 'file_based', file_path: path.join(ROOT, 'queue'), save_interval_ms: 1000 } } },
  'iii-directory': {
    auto_download: false,
    skills_folder: path.join(ROOT, 'skills'),
    agents_folder: path.join(ROOT, 'agents'),
    agents_skills_folder: path.join(ROOT, 'agents-skills'),
    global_agents_skills_folder: path.join(ROOT, 'global-skills'),
    global_agents_folder: path.join(ROOT, 'global-agents'),
  },
  harness: { default_filesystem_root: 'off', default_pending_timeout_ms: 30 * 24 * 3600 * 1000 },
}

export function start(name) {
  const args = []
  let bin = path.join(BIN, name)
  if (name === 'engine') {
    bin = ENGINE
    const config = path.join(ROOT, 'engine.yaml')
    fs.writeFileSync(
      config,
      `workers:
  - name: iii-worker-manager
    config: { host: 127.0.0.1, port: 49134 }
  - name: configuration
    config:
      adapter: { name: fs, config: { directory: ${path.join(ROOT, 'configuration')} } }
`,
    )
    args.push('--config', config, '--no-update-check')
  } else {
    args.push('--url', URL)
    if (seeds[name]) {
      const seed = path.join(ROOT, `${name}.seed.yaml`)
      fs.writeFileSync(seed, JSON.stringify(seeds[name]))
      args.push('--config', seed)
    }
  }
  const log = fs.openSync(path.join(LOGS, `${name}.log`), 'a')
  const child = spawn(bin, args, {
    cwd: ROOT,
    stdio: ['ignore', log, log],
    env: { PATH: process.env.PATH, HOME: ROOT, RUST_LOG: 'info', NO_COLOR: '1', III_TELEMETRY_ENABLED: 'false' },
  })
  fs.closeSync(log)
  const entry = { child, gone: new Promise((done) => child.on('exit', (code, signal) => done({ code, signal }))) }
  running.set(name, entry)
  entry.gone.then((how) => {
    entry.how = how
    if (!entry.asked) console.log(`!! ${name} ended by itself: ${JSON.stringify(how)}`)
  })
}

export async function stop(name, signal = 'SIGINT') {
  const entry = running.get(name)
  if (!entry || entry.how) return
  entry.asked = true
  entry.child.kill(signal)
  const timer = setTimeout(() => entry.child.kill('SIGKILL'), 15_000)
  await entry.gone
  clearTimeout(timer)
  running.delete(name)
}
export const stopAll = async () => {
  for (const name of [...running.keys()].reverse()) await stop(name)
}
const pid = (name) => running.get(name).child.pid
/** From now on, the most memory the worker takes. */
export const watchMemory = (name) => fs.writeFileSync(`/proc/${pid(name)}/clear_refs`, '5')
export const mostMemory = (name) => {
  const [, kb] = fs.readFileSync(`/proc/${pid(name)}/status`, 'utf8').match(/VmHWM:\s+(\d+)/)
  return `${Math.round(kb / 1024)} MB`
}

/** The lines of a worker's log, without colours. */
export const logOf = (name) => {
  const file = path.join(LOGS, `${name}.log`)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: colours
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\u001b\[[0-9;]*m/g, '').split('\n') : []
}

let iii
export function connect() {
  iii = registerWorker(URL, { workerName: 'try', otel: { enabled: false } })
  return iii
}
export const disconnect = () => iii.shutdown()
export const call = (function_id, payload = {}, timeoutMs = 30_000) => iii.call({ function_id, payload, timeoutMs })

/** Waits until somebody serves the function. */
export const served = (id) =>
  until(id, async () => {
    const { functions } = await call('engine::functions::list', { prefix: id, include_internal: true })
    return functions.some((fn) => fn.function_id === id)
  }, 60_000, 300)

/** A model that calls what the person's words name, once, and then says it is done. */
export function playModel() {
  const model = {
    id: 'made-up-model', provider: 'made-up', context_window: 10_000_000, max_output_tokens: 4096,
    supports_thinking: false, supports_tools: true, supports_vision: false, supports_cache: false, supports_structured_output: true,
  }
  const seen = []
  const reply = (content, stop_reason) => ({
    role: 'assistant', content, stop_reason, model: model.id, provider: model.provider, timestamp: Date.now(), usage: { input: 8, output: 4 },
  })
  iii.registerFunction('router::chat', async ({ writer_ref, messages, session_id }) => {
    const last = [...messages].reverse().find((m) => m.role === 'function_result' || JSON.stringify(m).includes('PLEASE'))
    const words = JSON.stringify(last ?? '')
    let message = reply([{ type: 'text', text: 'Done.' }], 'end')
    if (last?.role === 'user' && words.includes('PLEASE ASK'))
      message = reply(
        [{ type: 'function_call', id: `ask-${session_id}`, function_id: 'harness::ask', arguments: {
          questions: [{ header: 'Colour', question: 'Which colour should it be?', options: [{ label: 'Green' }, { label: 'Yellow' }] }] } }],
        'function_call',
      )
    if (last?.role === 'user' && words.includes('PLEASE PUBLISH'))
      message = reply([{ type: 'function_call', id: `publish-${session_id}`, function_id: 'try::publish', arguments: { what: 'nothing' } }], 'function_call')
    seen.push({ session_id, called: message.content[0].function_id ?? 'text' })
    await writer_ref.send({ type: 'done', message })
    await writer_ref.close()
    return { ok: true, provider: model.provider, model: model.id, stop_reason: message.stop_reason, usage: message.usage }
  })
  iii.registerFunction('router::abort', async () => ({ aborted: false }))
  iii.registerFunction('router::models::list', async () => ({ models: [model] }))
  iii.registerFunction('router::models::get', async ({ id }) => (id === model.id ? { model } : null))
  iii.registerFunction('router::models::supports', async ({ capability }) => ({ supported: capability === 'tools' }))
  iii.registerFunction('try::publish', async () => ({ published: true }), {
    description: 'Publishes nothing.',
    request_format: { type: 'object', properties: { what: { type: 'string' } } },
  })
  return seen
}
