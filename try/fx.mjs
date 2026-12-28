// What the real fx says and does over ACP, with a made-up model: its options, its mode with and without
// FX_PERMISSION_MODE, what is saved, and whether it asks before a command. node fx.mjs FX_BINARY
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const fx = process.argv[2]
const port = process.env.TOLD_MODEL_PORT
const settings = (more) => ({
  provider: 'told', models: { told: 'm' }, ...more,
  providers: { told: { protocol: 'openai-chat-completions', base_url: `http://127.0.0.1:${port}/v1`, auth: { type: 'none' },
    model_metadata: { m: { context_window: 100000, max_output_tokens: 4000, supports_tool_use: true } } } },
})

async function chat(name, saved, env, act) {
  const home = mkdtempSync(join(tmpdir(), 'fx-'))
  const cwd = join(home, 'project')
  mkdirSync(join(home, '.fx'), { recursive: true })
  mkdirSync(cwd)
  const file = join(home, '.fx', 'settings.json')
  writeFileSync(file, JSON.stringify(settings(saved ? { permission_mode: saved } : {})), { mode: 0o600 })
  const child = spawn(fx, ['acp'], { cwd, env: { HOME: home, PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
  let err = ''
  child.stderr.on('data', (data) => (err += data))
  const waits = new Map()
  const asked = []
  const heard = []
  let id = 0
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.method === 'session/request_permission') {
      asked.push({ title: message.params.toolCall?.title, input: message.params.toolCall?.rawInput, options: message.params.options.map((o) => `${o.optionId}/${o.kind}`), made: existsSync(join(cwd, 'made.txt')) })
      const no = message.params.options.find((o) => o.kind.startsWith('reject'))
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'selected', optionId: no.optionId } } })}\n`)
    } else if (message.method === 'session/update') {
      const u = message.params.update
      if (['tool_call', 'tool_call_update', 'agent_message_chunk'].includes(u.sessionUpdate)) heard.push([u.sessionUpdate, u.title, u.status, u.content?.text ?? u.content?.[0]?.content?.text].filter(Boolean).join(' ').slice(0, 200))
    } else if (message.id !== undefined && waits.has(message.id)) waits.get(message.id)(message)
  })
  const call = (method, params) => new Promise((resolve) => {
    const mine = ++id
    const late = setTimeout(() => resolve({ late: method, err: err.slice(-400) }), 40000)
    waits.set(mine, (message) => { clearTimeout(late); resolve(message.result ?? { error: message.error }) })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`)
  })
  const say = (what, value) => console.log(`${name} | ${what}: ${JSON.stringify(value).slice(0, 1500)}`)
  const options = (result) => (result.configOptions ?? []).map((o) => `${o.id}[${o.category}]=${o.currentValue} of ${(o.options ?? []).flatMap((x) => x.options ?? x).map((x) => x.value).join(',')}`)
  const start = await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
  if (name.includes('plain')) say('initialize', start)
  const session = await call('session/new', { cwd, mcpServers: [] })
  say('session/new', session.error ?? session.late ?? { options: options(session), modes: session.modes })
  const prompt = async (words) => {
    const before = asked.length
    const end = await call('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: words }] })
    say(`prompt "${words.slice(0, 40)}"`, { end: end.stopReason ?? end, asked: asked.slice(before), made: existsSync(join(cwd, 'made.txt')) })
    say('heard', heard.splice(0))
  }
  await act({ call, prompt, say, session, options })
  say('saved', JSON.parse(readFileSync(file, 'utf8')).permission_mode ?? null)
  child.stdin.end()
  setTimeout(() => child.kill(), 1000).unref()
}

const MAKE = 'run: echo x > made.txt'
await chat('plain', undefined, {}, ({ prompt }) => prompt(MAKE))
await chat('plain, FX_PERMISSION_MODE=ask', undefined, { FX_PERMISSION_MODE: 'ask' }, ({ prompt }) => prompt(MAKE))
await chat('saved auto, env ask', 'auto', { FX_PERMISSION_MODE: 'ask' }, ({ prompt }) => prompt(MAKE))
await chat('saved full-access, env auto', 'full-access', { FX_PERMISSION_MODE: 'auto' }, ({ prompt }) => prompt(MAKE))
await chat('saved full-access', 'full-access', {}, ({ prompt }) => prompt(MAKE))
await chat('saved ask', 'ask', {}, ({ prompt }) => prompt(MAKE))
await chat('saved auto, set ask', 'auto', {}, async ({ call, session, prompt, say, options }) => {
  const set = await call('session/set_config_option', { sessionId: session.sessionId, configId: 'mode', value: 'ask' })
  say('set mode ask', set.error ?? options(set))
  await prompt(MAKE)
})
process.exit(0)
