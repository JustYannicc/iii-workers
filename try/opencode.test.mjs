// iii's hooks in a conversation of the real OpenCode, with a made-up model.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { sleep, startStack, until } from './stack.mjs'

const REASON = 'Run the tests before you push.'
const HARNESS = 'acp-opencode'
const CHAT = 's_hooks'
const PORT = process.env.TOLD_MODEL_PORT
const asked = []
const heard = []
let stack
let model
let failed = false

const ran = (file) => existsSync(path.join(stack.project, file))
const chat = async () => JSON.stringify(await stack.call('session::messages', { session_id: CHAT, include_custom: true }))
async function turn(message) {
  const options = { metadata: { fs_scope: { root: stack.project } } }
  const { turn_id } = await stack.call('harness::send', { session_id: CHAT, harness: HARNESS, model: 'told/m', message, options }, 60_000)
  return until(`the turn of "${message}"`, async () => {
    const status = await stack.call('harness::status', { session_id: CHAT, verbose: true })
    return status.turn_id === turn_id && status.status !== 'running' && status
  }, 120)
}
const step = (name, run) =>
  test(name, async (t) => {
    if (failed) return t.skip('an earlier step failed')
    failed = true
    try {
      await run()
    } catch (error) {
      console.log('CHAT', (await chat().catch(String)).slice(-6000))
      console.log('ASKED', JSON.stringify(asked).slice(0, 3000), 'HEARD', JSON.stringify(heard).slice(0, 3000))
      throw error
    }
    failed = false
  })

before(async () => {
  model = spawn(process.execPath, [process.env.TOLD_MODEL], { stdio: 'inherit' })
  stack = await startStack(process.env.E2E_BIN)
  const provider = {
    npm: '@ai-sdk/openai-compatible', name: 'Told', options: { baseURL: `http://127.0.0.1:${PORT}/v1`, apiKey: 'x' },
    models: { m: { name: 'm', limit: { context: 100000, output: 4000 } } },
  }
  const settings = { model: 'told/m', small_model: 'told/m', enabled_providers: ['told'], permission: { bash: 'ask' }, provider: { told: provider } }
  writeFileSync(path.join(stack.project, 'opencode.json'), JSON.stringify(settings))
  // Its first look for the models runs in no project.
  writeFileSync(path.join(stack.logs, '../home/opencode.json'), JSON.stringify(settings))
  await stack.call('configuration::set', {
    id: 'acp-client',
    value: {
      agents: { opencode: { name: 'OpenCode', command: process.env.OPENCODE, args: ['acp'], env: { OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_CONFIG: path.join(stack.logs, '../home/opencode.json') } } },
      auto_detect: false, login_shell_path: false, iii_cli: false, auto_allow: true,
    },
  })
  stack.iii.registerFunction('rules::check', async (input) => {
    asked.push(input)
    return JSON.stringify(input.call.arguments).includes('pushed') ? { decision: 'deny', reason: REASON } : { decision: 'continue' }
  })
  stack.iii.registerFunction('rules::heard', async (input) => {
    heard.push(input)
    return { decision: 'continue' }
  })
  const args = { harnesses: ['acp-*'] }
  stack.iii.observe({ function_id: 'harness::hook::on-post-call', args }, 'rules::heard')
  stack.iii.observe({ function_id: 'harness::hook::on-pre-call', args: { ...args, timeout_ms: 20_000 } }, 'rules::check')
  await until('the hooks', async () => {
    const { hooks } = await stack.call('harness::hooks::list', {})
    return ['pre_call', 'post_call'].every((point) => hooks.find((hook) => hook.point === point).observers.length)
  })
})
after(async () => {
  if (failed) for (const log of ['acp-client', 'harness']) console.log(log, readFileSync(path.join(stack.logs, `${log}.log`), 'utf8').slice(-4000))
  model?.kill()
  await stack?.stop({ keep: failed })
})

step('OpenCode is ready, and says what a hook can do there', async () => {
  const entry = await until('OpenCode', async () => {
    const { harnesses } = await stack.call('harness::harnesses::list', {})
    const row = harnesses.find((harness) => harness.id === HARNESS)
    if (row?.state !== 'ready') throw new Error(JSON.stringify(row ?? harnesses.map((harness) => harness.id)))
    return row
  }, 120)
  assert.deepEqual(entry.hooks.pre_call, { can: ['deny'], only_when_asked: true })
  assert.deepEqual(entry.hooks.post_call, { can: [] })
})
step('a command no hook refuses runs, and the hook that listens hears of it', async () => {
  await turn('run: touch allowed')
  assert.ok(ran('allowed'))
  assert.ok(asked.some((input) => input.harness === HARNESS && input.call.arguments.command === 'touch allowed'))
  const input = await until('the hook hears', () => heard.find((input) => input.call.arguments.command === 'touch allowed'))
  assert.equal(input.harness, HARNESS)
  assert.equal(input.result.is_error, false)
  console.log('asked as', asked[0].call.function_id, JSON.stringify(asked[0].call.arguments), '| heard as', input.call.function_id, JSON.stringify(input.result.content))
})
step('a refused command does not run, and the chat says why', async () => {
  const before = heard.length
  const { status } = await turn('run: touch pushed')
  assert.ok(!ran('pushed'))
  assert.ok((await chat()).includes(REASON))
  console.log('the turn ended', status)
  await sleep(1000)
  assert.ok(!heard.slice(before).some((input) => JSON.stringify(input.call.arguments).includes('pushed')), JSON.stringify(heard.slice(before)))
})
step('the chat goes on', async () => {
  const { status } = await turn('run: touch afterwards')
  assert.equal(status, 'completed')
  assert.ok(ran('afterwards'))
})
