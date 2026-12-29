// Stands in for the Messages API on a runner: keeps every request's body, answers with a fixed text. No key, no network.
import http from 'node:http'
import { writeFileSync, mkdirSync } from 'node:fs'
const out = process.env.RECORD_DIR
mkdirSync(out, { recursive: true })
let n = 0
const sse = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const path = new URL(req.url, 'http://x').pathname
    if (path.endsWith('/models')) {
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ data: [{ type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }], has_more: false }))
    }
    if (path.endsWith('/count_tokens')) {
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ input_tokens: Math.ceil(body.length / 4) }))
    }
    writeFileSync(`${out}/${String(++n).padStart(2, '0')}.json`, body)
    res.setHeader('content-type', 'text/event-stream')
    res.end(
      sse('message_start', { message: { id: 'msg_recorded', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 1 } } }) +
      sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
      sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Recorded.' } }) +
      sse('content_block_stop', { index: 0 }) +
      sse('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }) +
      sse('message_stop', {}))
  })
}).listen(18099, '127.0.0.1')
