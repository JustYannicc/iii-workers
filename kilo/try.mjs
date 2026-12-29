// Real Kilo over raw ACP, with a made-up model that calls the question tool if it is offered one.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const WAIT = 40_000
async function once(told) {
  const seen = { offered: false, prompts: 0 }
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (req.method !== 'POST') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'm', object: 'model' }] }))
      const asked = JSON.parse(body)
      const names = (asked.tools ?? []).map((t) => t.function?.name)
      seen.prompts++
      if (names.length) seen.tools = names.length
      const tool = names.includes('question')
      seen.offered ||= tool
      const done = asked.messages.some((m) => m.role === 'tool')
      const args = { questions: [{ question: 'Red or blue?', header: 'Colour', options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }] }
      const message = tool && !done
        ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'question', arguments: JSON.stringify(args) } }] }
        : { role: 'assistant', content: 'Red or blue?' }
      const finish_reason = message.tool_calls ? 'tool_calls' : 'stop'
      const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
      const base = { id: 'x', created: 1, model: 'm' }
      if (!asked.stream) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage }))
      }
      const chunk = (choices, more) => `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...more })}\n\n`
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(chunk([{ index: 0, delta: message, finish_reason: null }]))
      res.write(chunk([{ index: 0, delta: {}, finish_reason }]))
      res.end(`${chunk([], { usage })}data: [DONE]\n\n`)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const home = mkdtempSync(join(tmpdir(), 'kilo-'))
  const work = join(home, 'work')
  mkdirSync(work)
  const config = JSON.stringify({
    model: 'told/m', small_model: 'told/m',
    provider: { told: { npm: '@ai-sdk/openai-compatible', name: 'Told', options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'x' }, models: { m: { name: 'm', tool_call: true } } } },
  })
  mkdirSync(join(home, '.config/kilo'), { recursive: true })
  writeFileSync(join(home, '.config/kilo/kilo.json'), config)
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, KILO_CONFIG_CONTENT: config, ...(told ? { KILO_CLIENT: 'acp' } : {}) }
  const child = spawn('kilo', ['acp'], { cwd: work, env, detached: true })
  let err = ''
  child.stderr.on('data', (d) => (err += d))
  const waiting = new Map()
  let id = 0, rest = '', said = ''
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  const ask = (method, params) => new Promise((ok, no) => { waiting.set(++id, { ok, no }); send({ id, method, params }) })
  child.stdout.on('data', (d) => {
    rest += d
    const lines = rest.split('\n')
    rest = lines.pop()
    for (const line of lines) {
      let m
      try { m = JSON.parse(line) } catch { continue }
      if (m.method && m.id !== undefined) { seen.requests = [...(seen.requests ?? []), m.method]; send({ id: m.id, error: { code: -32601, message: 'no' } }) }
      else if (m.method === 'session/update') { const u = m.params.update; if (u.sessionUpdate === 'agent_message_chunk') said += u.content.text ?? '' }
      else if (waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.no(new Error(JSON.stringify(m.error))) : w.ok(m.result) }
    }
  })
  const late = (ms, what) => new Promise((_, no) => setTimeout(() => no(new Error(`no answer to ${what} in ${ms / 1000} s`)), ms))
  const result = { told, ...{} }
  try {
    await Promise.race([ask('initialize', { protocolVersion: 1, clientCapabilities: {} }), late(60_000, 'initialize')])
    const session = await Promise.race([ask('session/new', { cwd: work, mcpServers: [] }), late(60_000, 'session/new')])
    const answer = await Promise.race([ask('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'Ask me for a colour.' }] }), late(WAIT, 'session/prompt')])
    result.stop = answer.stopReason
  } catch (error) { result.error = error.message }
  Object.assign(result, seen, { said })
  if (result.error && !seen.prompts) result.stderr = err.slice(-1500)
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
  server.close(); server.closeAllConnections()
  return result
}
const [without, withIt] = await Promise.all([once(false), once(true)])
console.log('WITHOUT', JSON.stringify(without))
console.log('WITH   ', JSON.stringify(withIt))
const good = withIt.stop === 'end_turn' && !withIt.offered && withIt.said.includes('Red or blue?')
console.log(good ? 'GOOD with the variable' : 'BAD with the variable')
process.exit(good ? 0 : 1)
