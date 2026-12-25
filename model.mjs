// A made-up OpenAI server on loopback. A message `held-try {"tag","calls":[{function,payload}],"think_ms"}` gets
// those calls, all in one step, and after their results a sentence. Every request is a line of JSON on stdout,
// so the script can count how often a chat asked the model.
// node model.mjs PORT
import { createServer } from 'node:http'
const port = Number(process.argv[2])
const MODELS = ['gpt-6-luna', 'gpt-6-sol']
const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(' '))
const log = (line) => console.log(JSON.stringify({ at: new Date().toISOString(), ...line }))
const asked = new Map()
let ids = 0
createServer(async (req, res) => {
  const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET' && req.url.endsWith('/models')) return json(200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model' })) })
  let raw = ''
  for await (const part of req) raw += part
  if (!req.url.endsWith('/chat/completions')) return json(404, { error: { message: 'not in the made-up model' } })
  const body = JSON.parse(raw)
  const messages = body.messages ?? []
  const said = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content).trim())
  const naming = /^First message:\n<<<\n/.test(said.at(-1) ?? '')
  const at = messages.findLastIndex((m) => m.role === 'user' && textOf(m.content).trim().startsWith('held-try '))
  const other = !naming && at < 0
  let text = 'Fine.', calls = []
  if (naming) text = JSON.stringify({ title: 'A held call', description: 'A made-up chat' })
  else if (!other) {
    const ask = JSON.parse(textOf(messages[at].content).trim().slice('held-try '.length))
    const results = messages.slice(at).filter((m) => m.role === 'tool').map((m) => textOf(m.content))
    const n = (asked.get(ask.tag) ?? 0) + 1
    asked.set(ask.tag, n)
    log({ tag: ask.tag, ask: n, results })
    if (results.length) text = `done: ${results.join(' | ').slice(0, 600)}`
    else calls = ask.calls ?? []
    if (n === 1 && ask.think_ms) {
      await new Promise((r) => setTimeout(r, ask.think_ms))
      if (res.destroyed) return log({ tag: ask.tag, ask: n, gone: true })
    }
  }
  const tool = body.tools?.find((t) => t.function?.name === 'agent_call') ?? body.tools?.[0]
  if (calls.length && !tool) { log({ note: 'no tool offered' }); calls = [] }
  const usage = { prompt_tokens: 1200, completion_tokens: 40, total_tokens: 1240 }
  const base = { id: 'chatcmpl-scratch', created: Math.floor(Date.now() / 1000), model: body.model }
  if (!body.stream) return json(200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage })
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (choices, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`)
  if (calls.length) calls.forEach((c, index) => send([{ index: 0, delta: { tool_calls: [{ index, id: `call_${Date.now().toString(36)}_${++ids}`, type: 'function', function: { name: tool.function.name, arguments: JSON.stringify({ function: c.function, description: `Call ${c.function}`, payload: c.payload }) } }] }, finish_reason: null }]))
  else send([{ index: 0, delta: { content: text }, finish_reason: null }])
  send([{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }])
  send([], { usage })
  res.end('data: [DONE]\n\n')
}).listen(port, '127.0.0.1', () => log({ note: `made-up model on 127.0.0.1:${port}` }))
