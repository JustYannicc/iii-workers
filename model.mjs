// A made-up model in Anthropic's format. "SLOW n" in the last user message: the answer takes n seconds, a word each half second.
import { createServer } from 'node:http'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
createServer(async (q, r) => {
  if (q.method === 'GET') return r.setHeader('content-type', 'application/json').end(JSON.stringify({ data: [{ id: 'claude-opus-5-6', type: 'model', display_name: 'Made-up model', max_input_tokens: 200000, max_tokens: 32000 }], has_more: false }))
  let body = ''; for await (const c of q) body += c
  const b = JSON.parse(body || '{}'), last = JSON.stringify((b.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? '')
  const n = Number(last.match(/SLOW (\d+)/)?.[1] ?? 0) * 2
  console.log(new Date().toISOString(), q.url, b.stream ? 'stream' : 'whole', n, last.slice(-60))
  const usage = { input_tokens: 11, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const head = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: b.model, stop_reason: null, stop_sequence: null, usage }
  if (!b.stream) return r.setHeader('content-type', 'application/json').end(JSON.stringify({ ...head, content: [{ type: 'text', text: 'A title' }], stop_reason: 'end_turn' }))
  r.writeHead(200, { 'content-type': 'text/event-stream' })
  const put = (o) => r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`)
  put({ type: 'message_start', message: { ...head, content: [] } })
  put({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  for (let i = 1; i <= n && !r.destroyed; i++) { put({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `word${i} ` } }); await wait(500) }
  put({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'THE-END' } })
  put({ type: 'content_block_stop', index: 0 })
  put({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }); put({ type: 'message_stop' }); r.end()
}).listen(27690, '127.0.0.1')
