// iii's memory in a Claude Code conversation: a real engine, real workers, the real Claude Code, a made-up API. Usage: node try.mjs BIN_DIR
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
json('memory.yaml', { data_dir: at('memory'), other_agents: true, local_only: false, extraction_model: 'made-up::small' })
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
  const iii = registerWorker(url, { workerName: 'memory-try' })
  const call = (function_id, payload, timeoutMs = 20_000) => iii.trigger ? iii.trigger({ function_id, payload, timeoutMs }) : iii.call({ function_id, payload, timeoutMs })
  worker('queue', 'queue.yaml'); worker('state'); worker('iii-directory', 'iii-directory.yaml'); worker('session-manager', 'session-manager.yaml'); worker('context-manager', 'context-manager.yaml'); worker('cron')
  await sleep(2500)
  worker('harness', 'harness.yaml')
  await sleep(2000)
  worker('provider-claude-code', 'claude.yaml')

  // The model memory learns with: made up too.
  const learnt = []
  iii.registerFunction('router::provider::list', async () => ({ providers: [{ id: 'made-up', display_name: 'Made up', locality: 'local', default_model: 'made-up::small' }] }))
  iii.registerFunction('router::complete', async (input) => {
    learnt.push(JSON.stringify(input))
    return { message: { role: 'assistant', stop_reason: 'stop', content: [{ type: 'text', text: '[]' }] }, usage: { input: 10, output: 1 } }
  })
  await until('the harness', () => call('harness::harnesses::list', {}))
  worker('memory', 'memory.yaml')
  await until('memory', () => call('memory::rule::set', { bank: 'main', name: 'style', content: 'Always name the oven temperature.' }))
  const saved = await call('memory::save', { bank: 'main', text: 'The user likes rye bread best.', entities: ['user', 'bread'] })
  await until('Claude Code in the list', async () => (await call('harness::harnesses::list', {})).harnesses.find((h) => h.id === 'claude-code' && h.state === 'ready'))
  await until("memory's hook", async () => (await call('harness::hooks::list', {})).hooks.find((h) => h.point === 'pre_prompt')?.observers.length)

  const session_id = 's_memory_try'
  const entries = async () => (await call('session::messages', { session_id, include_custom: true, limit: 200 })).messages
  const notes = async () => (await entries()).filter((e) => e.custom?.custom_type === 'model_notice').map((e) => e.custom.data.text)
  // What Claude Code sent with its latest request of the conversation.
  const sent = () => readFileSync(at('api.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.main).at(-1)?.whole ?? ''
  const count = (text, words) => text.split(words).length - 1
  const RULES = 'Memory of iii, the workspace this conversation runs in'
  async function turn(text, seconds = 90) {
    const { turn_id } = await call('harness::send', { session_id, message: text, harness: 'claude-code', options: { metadata: { fs_scope: { root: at('web') } } } }, 60_000)
    return until(`the turn "${text}"`, async () => { const s = await call('harness::status', { session_id, verbose: true }); return s.turn_id === turn_id && s.status !== 'running' && s }, seconds)
  }

  const first = await turn('Which bread do I like?')
  check('the first turn ends well', first.status === 'completed', first)
  check('Claude reads the rule with the first message', count(sent(), 'Always name the oven temperature.') === 1 && count(sent(), RULES) === 1, sent().slice(-3000))
  check('and the memory that fits it', sent().includes('likes rye bread best'), { saved, sent: sent().slice(-3000) })
  check('both are in the chat as notes', (await notes()).length === 2, await notes())
  console.log(`     what the chat keeps: ${JSON.stringify((await entries()).filter((e) => e.custom?.custom_type === 'model_notice').map((e) => ({ kind: e.custom.data.kind, text: e.custom.data.text })))}`)
  const mine = (await entries()).filter((e) => e.message?.role === 'user').map((e) => e.message.content)
  check("the person's message is only theirs", mine.length === 1 && mine[0].length === 1 && mine[0][0].text === 'Which bread do I like?', mine)

  await turn('And which one does the user like on Sunday, bread again?')
  check('the second message brings neither again', count(sent(), RULES) === 1 && count(sent(), 'likes rye bread best') === 1, sent().slice(-4000))
  check('but the reminder of the rule', count(sent(), 'Standing instructions') === 1, sent().slice(-3000))

  await call('memory::rule::set', { bank: 'main', name: 'style', content: 'Always name the baking time.' })
  await turn('Thanks, how long?')
  check('a changed rule is told with the next message', count(sent(), RULES) === 2 && sent().includes('Always name the baking time.'), sent().slice(-3000))

  await until('memory learning from the chat', () => learnt.some((asked) => asked.includes('Which bread do I like?')), 60)
  check('what memory told is not learnt again', !learnt.some((asked) => asked.includes(RULES)), learnt.at(-1)?.slice(-2000))

  // Memory is away: the message goes on without it.
  children.memory.kill('SIGKILL')
  await sleep(1500)
  const without = await turn('Hello without memory')
  check('without memory the message still goes', without.status === 'completed' && sent().includes('Hello without memory'), without)

  console.log(failed ? `${failed} FAILED` : 'all as expected')
}

const guard = setTimeout(() => { console.log('FAIL the whole try took too long'); stop(1) }, 480_000)
function stop(code) {
  clearTimeout(guard)
  for (const child of Object.values(children)) child.kill('SIGTERM')
  process.exit(code)
}
main().then(() => stop(failed ? 1 : 0), (error) => { console.log(`FAIL ${error.stack}`); stop(1) })
