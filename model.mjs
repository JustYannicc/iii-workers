// Stands in for the model: answers every request with one sentence and keeps what it was sent.
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
const [, , port, out] = process.argv
createServer(async (req, res) => {
  if (req.method === 'GET') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'claude-opus-5-6', type: 'model', display_name: 'Claude Opus 5.6', max_input_tokens: 200000, max_tokens: 64000, capabilities: { image_input: { supported: true } } }], has_more: false }))
  if (req.method === 'HEAD') return res.writeHead(200).end()
  const parts = []; for await (const p of req) parts.push(p)
  const body = JSON.parse(Buffer.concat(parts)); appendFileSync(out, `${JSON.stringify(body)}\n`)
  // Claude Code opens an attached picture with its own Read: ask for each one the message names and it hasn't read.
  const all = JSON.stringify(body.messages ?? []), theirs = JSON.stringify((body.messages ?? []).filter((m) => m.role === 'user'))
  const paths = [...new Set(theirs.match(/\/[^\s"'`<>()\\]+\.png/g) ?? [])]
  const reads = (body.tools ?? []).some((t) => t.name === 'Read') && !all.includes('"tool_use"') && !all.includes('"image"') ? paths : []
  const text = 'I have seen both.', usage = { input_tokens: 10, output_tokens: 5 }
  const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage }
  if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' }))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message }); send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }); send('content_block_stop', { index: 0 })
  reads.forEach((file_path, i) => {
    send('content_block_start', { index: i + 1, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${i}`, name: 'Read', input: {} } })
    send('content_block_delta', { index: i + 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path }) } }); send('content_block_stop', { index: i + 1 })
  })
  send('message_delta', { delta: { stop_reason: reads.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }); send('message_stop', {}); res.end()
}).listen(Number(port), '127.0.0.1')
