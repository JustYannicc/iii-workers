// A made-up Anthropic: every answer is the same short title and draft.
import { createServer } from 'node:http'
const text = '{"title":"Pears by the gate"}\n<draft>Pears by the gate</draft>'
createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  if (req.method === 'GET') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ type: 'model', id: 'claude-haiku-5-5', display_name: 'Haiku', created_at: '2026-10-01T00:00:00Z' }], has_more: false }))
  if (!req.headers['x-api-key'] && !req.headers.authorization) return res.writeHead(401).end('{}')
  if (process.env.MADE_UP === 'limit') return res.writeHead(400, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"invalid_request_error","message":"made up"}}')
  const { model, stream } = JSON.parse(body)
  const message = { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 9, output_tokens: 9 } }
  if (!stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' }))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message })
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } })
  send('message_stop', {})
  res.end()
}).listen(Number(process.env.PORT ?? 49391), '127.0.0.1')
