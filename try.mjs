// Real fx over ACP. The only model is this HTTP server on the runner.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'

const [binary, version] = process.argv.slice(2)
const modern = version !== '0.0.12'
const first = 'List the weekdays.'
const second = 'Only name Tuesday.'
const final = 'Tuesday only.'
const lateText = 'Start a separate reply.'
let sawLate = 0
const ready = Promise.withResolvers()
const release = Promise.withResolvers()
let sawSecond = 0
const server = createServer(async (request, response) => {
  if (request.method !== 'POST') {
    response.end(JSON.stringify({ object: 'list', data: [{ id: 'm', object: 'model' }] }))
    return
  }
  let raw = ''
  for await (const chunk of request) raw += chunk
  const { messages, stream } = JSON.parse(raw)
  const people = messages.filter(m => m.role === 'user').map(m => JSON.stringify(m.content))
  const late = people.some(m => m.includes(lateText))
  const corrected = !late && people.some(m => m.includes(second))
  if (late) {
    assert.equal(people.join('').split(lateText).length - 1, 1)
    sawLate++
  }
  if (corrected) {
    assert.equal(people.join('').split(second).length - 1, 1)
    sawSecond++
  }
  console.log('model', { stream, corrected, sawSecond, sawLate })
  const message = { role: 'assistant', content: late ? 'Separate reply.' : corrected ? final : 'Starting the list.' }
  const base = { id: 'test', created: 1, model: 'm' }
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
  const data = (choices, extra) => 'data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra }) + '\n\n'
  if (stream) {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(data([{ index: 0, delta: message, finish_reason: null }]))
  }
  if (!corrected) {
    ready.resolve()
    await release.promise
  }
  if (stream) {
    response.write(data([{ index: 0, delta: {}, finish_reason: 'stop' }]))
    response.end(data([], { usage }) + 'data: [DONE]\n\n')
  } else {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: 'stop' }], usage }))
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const home = mkdtempSync(join(tmpdir(), 'fx-'))
const cwd = join(home, 'project')
mkdirSync(join(home, '.fx'))
mkdirSync(cwd)
writeFileSync(join(home, '.fx', 'settings.json'), JSON.stringify({
  provider: 'told', models: { told: 'm' },
  providers: { told: { protocol: 'openai-chat-completions',
    base_url: 'http://127.0.0.1:' + server.address().port + '/v1', auth: { type: 'none' },
    model_metadata: { m: { context_window: 100000, max_output_tokens: 4000, supports_tool_use: true } } } }
}), { mode: 0o600 })
const child = spawn(binary, ['acp'], { cwd, env: { HOME: home, PATH: process.env.PATH }, stdio: ['pipe','pipe','inherit'] })
const pending = new Map()
let text = ''
let id = 0
const time = Date.now()
createInterface({ input: child.stdout }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'session/update') {
    const u = message.params.update
    if (u.sessionUpdate === 'agent_message_chunk') text += u.content?.text ?? ''
    console.log(Date.now() - time, u.sessionUpdate)
  } else if (pending.has(message.id)) {
    console.log(Date.now() - time, 'answer', message.id, message.error?.code ?? message.result?.stopReason ?? 'ok')
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
})
const call = (method, params) => new Promise(resolve => {
  pending.set(++id, resolve)
  console.log(Date.now() - time, 'send', id, method, params._meta?.fx?.steer === true)
  child.stdin.write(JSON.stringify({ jsonrpc:'2.0', id, method, params }) + '\n')
})
const timer = setTimeout(() => { throw new Error('Timed out with ' + [...pending.keys()] + ' unanswered') }, 40000)
try {
  const init = await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
  const offered = init.result?.agentCapabilities?._meta?.fx?.steering === true
  console.log('fx', version, init.result?.agentInfo?.version, { offered })
  assert.equal(offered, modern)
  const session = await call('session/new', { cwd, mcpServers: [] })
  const sessionId = session.result?.sessionId
  assert.ok(sessionId)
  const prompt = (words, steer) => call('session/prompt', { sessionId, prompt: [{ type: 'text', text: words }], ...(steer && { _meta: { fx: { steer: true } } }) })
  const original = prompt(first, false)
  await ready.promise
  assert.ok(pending.has(3))
  const steer = offered && prompt(second, true)
  await wait(500)
  release.resolve()
  const one = await original
  const two = await (steer || prompt(second, false))
  assert.ok(!one.error && !two.error)
  assert.equal(sawSecond, 1)
  assert.ok(text.includes(final), text)
  if (offered) {
    assert.equal(two.result?._meta?.fx?.steering, 'absorbed')
    // After the turn, fx can take the request as its next prompt itself.
    // Retry only when fx explicitly says it did not take it.
    const late = await prompt(lateText, true)
    if (late.error) {
      assert.equal(late.error.code, -32600)
      assert.ok((await prompt(lateText, false)).result)
    }
    assert.equal(sawLate, 1)
    assert.ok(text.includes('Separate reply.'))
    assert.equal(sawSecond, 1)
  }
  console.log(offered ? 'Steered once. A late message started the next prompt once.' : 'No steering. The next plain prompt got the message once.')
} finally {
  clearTimeout(timer)
  release.resolve()
  child.stdin.end()
  server.close()
  server.closeAllConnections()
  setTimeout(() => child.kill(), 1000).unref()
}
