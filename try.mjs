// iii's hooks in a Claude Code conversation: a real engine, real workers, the real Claude Code, a made-up API. Usage: node try.mjs BIN_DIR
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { registerWorker } from 'iii-sdk'

const bin = path.resolve(process.argv[2])
const root = path.resolve('run')
const at = (...p) => path.join(root, ...p)
const [ENGINE, API] = [49871, 49872]
const url = `ws://127.0.0.1:${ENGINE}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const children = {}
for (const dir of ['configuration', 'logs', 'home/claude', 'web', 'state', 'sessions', 'skills', 'agents']) mkdirSync(at(dir), { recursive: true })
const json = (file, value) => writeFileSync(at(file), JSON.stringify(value))

json('home/claude/.claude.json', { hasCompletedOnboarding: true, theme: 'dark', customApiKeyResponses: { approved: ['made-up-key-000000000'.slice(-20)], rejected: [] }, projects: { [at('web')]: { hasTrustDialogAccepted: true } } })
json('home/claude/settings.json', { env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${API}`, ANTHROPIC_API_KEY: 'made-up-key-000000000', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, permissions: { allow: ['Bash(touch:*)'] } })
json('engine.yaml', { workers: [{ name: 'iii-worker-manager', config: { host: '127.0.0.1', port: ENGINE } }, { name: 'configuration', config: { adapter: { name: 'fs', config: { directory: at('configuration') } } } }] })
json('queue.yaml', { adapter: { name: 'builtin', config: { store_method: 'file_based', file_path: at('queue'), save_interval_ms: 1000 } } })
json('session-manager.yaml', { adapter: { name: 'fs', config: { data_dir: at('sessions') } } })
json('iii-directory.yaml', { auto_download: false, skills_folder: at('skills'), agents_folder: at('agents') })
json('context-manager.yaml', { lease_dir: at('leases') })
json('harness.yaml', { default_filesystem_root: 'off' })
json('claude.yaml', { harness: { claude: process.env.CLAUDE_BIN, config_dir: at('home/claude'), state_dir: at('state/claude'), stream: false } })

const env = { PATH: process.env.PATH, HOME: at('home'), LANG: 'en_US.UTF-8', TERM: 'xterm-256color', RUST_LOG: 'info', III_TELEMETRY_ENABLED: 'false', DISABLE_AUTOUPDATER: '1', ANTHROPIC_BASE_URL: `http://127.0.0.1:${API}`, ANTHROPIC_API_KEY: 'made-up-key-000000000' }
function start(name, file, args) {
  const log = openSync(at('logs', `${name}.log`), 'a')
  children[name] = spawn(file, args, { cwd: root, env, stdio: ['ignore', log, log] })
}
const worker = (name, config) => start(name, path.join(bin, name), ['--url', url, ...(config ? ['--config', at(config)] : [])])

let failed = 0
function check(what, ok, seen) {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `\n     seen: ${JSON.stringify(seen)?.slice(0, 1500)}`}`)
}
async function until(what, ask, seconds = 60) {
  const end = Date.now() + seconds * 1000
  let last
  while (Date.now() < end) {
    try { last = await ask(); if (last) return last } catch (error) { last = String(error?.message ?? error) }
    await sleep(400)
  }
  throw new Error(`${what}: not within ${seconds} s (${JSON.stringify(last)?.slice(0, 400)})`)
}

async function main() {
  start('api', 'python3', [path.resolve('api.py'), String(API), at('api.log')])
  start('engine', path.join(bin, 'iii'), ['--config', at('engine.yaml'), '--no-update-check'])
  await sleep(2500)
  const iii = registerWorker(url, { workerName: 'hook-try' })
  const call = (function_id, payload, timeoutMs = 20_000) => iii.trigger ? iii.trigger({ function_id, payload, timeoutMs }) : iii.call({ function_id, payload, timeoutMs })
  worker('queue', 'queue.yaml'); worker('state'); worker('iii-directory', 'iii-directory.yaml'); worker('session-manager', 'session-manager.yaml'); worker('context-manager', 'context-manager.yaml'); worker('cron')
  await sleep(2500)
  worker('harness', 'harness.yaml')
  await sleep(2000)
  worker('provider-claude-code', 'claude.yaml')

  // The hook: refuses a push, lets the rest go on; `onCall` lets a test do something while it thinks.
  const asked = []; const others = []
  let onCall = async () => {}
  iii.registerFunction('rules::check', async (input) => {
    asked.push(input)
    await onCall(input)
    return input.call.arguments.command?.includes('pushed') ? { decision: 'deny', reason: 'Run the tests before you push.' } : { decision: 'continue' }
  })
  iii.registerFunction('audit::iii-only', async (input) => { others.push(input); return { decision: 'deny', reason: 'never here' } })
  await until('the harness', () => call('harness::harnesses::list', {}))
  iii.observe({ function_id: 'harness::hook::on-pre-call', args: { harnesses: ['claude-code'], timeout_ms: 20_000 } }, 'rules::check')
  iii.observe({ function_id: 'harness::hook::on-pre-call' }, 'audit::iii-only')

  const entry = await until('Claude Code in the list', async () => (await call('harness::harnesses::list', {})).harnesses.find((h) => h.id === 'claude-code' && h.state === 'ready'))
  check('the list says that a hook can refuse there', JSON.stringify(entry.hooks) === '{"pre_call":{"can":["deny"]}}', entry)
  await until('both observers', async () => { const row = (await call('harness::hooks::list', {})).hooks.find((h) => h.point === 'pre_call'); return row.observers.length >= 2 && row })

  const session_id = 's_hook_try'
  const messages = async () => JSON.stringify(await call('session::messages', { session_id }))
  async function turn(text, seconds = 90) {
    const { turn_id } = await call('harness::send', { session_id, message: text, harness: 'claude-code', options: { metadata: { fs_scope: { root: at('web') } } } }, 60_000)
    return until(`the turn "${text}"`, async () => { const s = await call('harness::status', { session_id, verbose: true }); return s.turn_id === turn_id && s.status !== 'running' && s }, seconds)
  }

  const allowed = await turn('RUN touch allowed')
  check('a call no hook refuses runs', existsSync(at('web/allowed')), { allowed, messages: await messages() })
  const input = asked[0]
  check("the hook sees the chat's own names", input?.harness === 'claude-code' && input?.session_id === session_id && input?.call.function_id === 'claude-code::Bash' && input?.call.arguments.command === 'touch allowed' && !('step' in input), input)

  const refused = await turn('RUN touch pushed')
  check('a refused call does not run', asked.length >= 2 && !existsSync(at('web/pushed')), { asked: asked.length, refused })
  check('the reason is in the chat, and the turn ended well', (await messages()).includes('Run the tests before you push.') && refused.status === 'completed', { refused, messages: await messages() })
  check('Claude read the reason', readFileSync(at('api.log'), 'utf8').includes('Run the tests before you push.'), 'not in what the made-up API got')
  check('a hook that names no harness is not asked', others.length === 0, others)

  // The harness dies while the hook thinks: a chat whose hook must agree does not run the call.
  onCall = async () => { children.harness.kill('SIGKILL'); await sleep(500) }
  const before = asked.length
  await call('harness::send', { session_id, message: 'RUN touch while-away', harness: 'claude-code', options: { metadata: { fs_scope: { root: at('web') } } } }, 60_000)
  await until('the hook asked a third time', () => asked.length > before)
  await until('Claude was told', () => readFileSync(at('api.log'), 'utf8').includes('could not be asked'), 80)
  check('with the harness gone, the call does not run', !existsSync(at('web/while-away')), 'the file is there')

  console.log(failed ? `${failed} FAILED` : 'all as expected')
}

const guard = setTimeout(() => { console.log('FAIL the whole try took too long'); stop(1) }, 480_000)
function stop(code) {
  clearTimeout(guard)
  for (const child of Object.values(children)) child.kill('SIGTERM')
  process.exit(code)
}
main().then(() => stop(failed ? 1 : 0), (error) => { console.log(`FAIL ${error.stack}`); stop(1) })
