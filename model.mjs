// A made-up OpenAI server on loopback that takes its time and counts tokens (four characters each).
// `long-try {"tag","steps"}` gets `steps` calls that read a large value, one per step, then a sentence. A request
// whose system prompt asks for a summary takes SUMMARY_MS. Every request is a line of JSON on stdout.
// node model.mjs PORT
import { createServer } from 'node:http'
const port = Number(process.argv[2])
const REPLY_MS = Number(process.env.REPLY_MS ?? 400), SUMMARY_MS = Number(process.env.SUMMARY_MS ?? 5_000)
const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(' '))
const log = (line) => console.log(JSON.stringify({ at: Date.now(), ...line }))
const tokens = (v) => Math.ceil(JSON.stringify(v ?? '').length / 4)
let ids = 0
const sent = new Map()
createServer(async (req, res) => {
  const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET' && req.url.endsWith('/models')) return json(200, { object: 'list', data: [{ id: 'gpt-6-luna', object: 'model' }] })
  let raw = ''
  for await (const part of req) raw += part
  if (!req.url.endsWith('/chat/completions')) return json(404, { error: { message: 'not in the made-up model' } })
  const body = JSON.parse(raw), messages = body.messages ?? []
  const system = messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => textOf(m.content)).join('\n')
  const last = textOf(messages.findLast((m) => m.role === 'user')?.content)
  // Its own request about the conversation's text, or one more message inside the conversation's request.
  const inside = last.includes('This conversation is about to be shortened')
  const summary = inside || /anchored summary/.test(system)
  const naming = messages.some((m) => m.role === 'user' && /^First message:\n<<<\n/.test(textOf(m.content).trim()))
  const prompt_tokens = tokens(messages) + tokens(body.tools)
  const kind = summary ? 'summary' : naming ? 'title' : 'reply'
  const tag = raw.match(/tag=([\w-]+)/)?.[1]
  // What a provider's prompt cache would serve: the tools and the messages an earlier request of this chat began with.
  const parts = [body.tools ?? [], ...messages].map((part) => JSON.stringify(part))
  const same = (seen) => { let n = 0; while (n < parts.length && seen[n] === parts[n]) n++; return n }
  const best = Math.max(0, ...(sent.get(tag) ?? []).map(same))
  const cached_tokens = Math.min(prompt_tokens, Math.ceil(parts.slice(0, best).join('').length / 4))
  if (tag) sent.set(tag, [...(sent.get(tag) ?? []), parts].slice(-6))
  log({ kind, tag, prompt_tokens, cached_tokens, inside, phase: 'start' })
  const at = messages.findLastIndex((m) => m.role === 'user' && textOf(m.content).includes('long-try '))
  let text = 'Fine.', call = false
  if (summary) text = `## Goal\n- tag=${tag}\n\n## Progress\n${'- a fact the summary keeps\n'.repeat(150)}\n## Next Steps\n- go on\n\n## Relevant Files\n- none\n`
  else if (naming) text = JSON.stringify({ title: 'A long chat', description: 'Made up' })
  else if (at >= 0) {
    const steps = Number(textOf(messages[at].content).match(/steps=(\d+)/)?.[1] ?? 0)
    call = messages.slice(at).filter((m) => m.role === 'tool').length < steps
  }
  await new Promise((r) => setTimeout(r, summary ? SUMMARY_MS : REPLY_MS))
  if (res.destroyed) return log({ kind, tag, phase: 'gone' })
  const tool = body.tools?.find((t) => t.function?.name === 'agent_call') ?? body.tools?.[0]
  const usage = { prompt_tokens, completion_tokens: tokens(text), total_tokens: prompt_tokens + tokens(text), prompt_tokens_details: { cached_tokens } }
  log({ kind, tag, prompt_tokens, cached_tokens, inside, completion_tokens: usage.completion_tokens, phase: 'end' })
  const base = { id: 'chatcmpl-scratch', created: Math.floor(Date.now() / 1000), model: body.model }
  if (!body.stream) return json(200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage })
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (choices, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`)
  if (call && tool) send([{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${++ids}`, type: 'function', function: { name: tool.function.name, arguments: JSON.stringify({ function: 'long-try::read', description: 'Read a file', payload: { tag } }) } }] }, finish_reason: null }])
  else send([{ index: 0, delta: { content: text }, finish_reason: null }])
  send([{ index: 0, delta: {}, finish_reason: call && tool ? 'tool_calls' : 'stop' }])
  send([], { usage })
  res.end('data: [DONE]\n\n')
}).listen(port, '127.0.0.1', () => log({ note: `made-up model on 127.0.0.1:${port}` }))
