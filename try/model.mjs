// A made-up Anthropic server on loopback: it streams the person's words back, slowly enough to see a chat at work.
import { createServer } from 'node:http'
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  if (req.method === 'GET') {
    const model = { type: 'model', id: 'claude-sonnet-5-6', display_name: 'Sonnet 5.6', created_at: '2026-01-01T00:00:00Z' }
    return res.setHeader('content-type', 'application/json').end(JSON.stringify({ data: [model], has_more: false }))
  }
  const ask = JSON.parse(body || '{}'), last = ask.messages?.findLast((m) => m.role === 'user')?.content ?? ''
  const said = typeof last === 'string' ? last : last.map((part) => part.text ?? '').join(' ')
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  res.setHeader('content-type', 'text/event-stream')
  const usage = { input_tokens: 10, output_tokens: 1 }
  send('message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: ask.model, content: [], stop_reason: null, stop_sequence: null, usage } })
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  for (const text of ['This is ', 'the made-up ', 'model. ', 'You wrote: ', said.slice(-60)]) { send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }); await wait(400) }
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } })
  send('message_stop', {}); res.end()
}).listen(Number(process.argv[2]), '127.0.0.1')
