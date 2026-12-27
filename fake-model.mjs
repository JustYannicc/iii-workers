// Stands in for Anthropic: answers each case as a good model would, or, with "always", every one with the sentence.
import http from 'node:http'
const always = process.argv[2] === 'always'
const cut = process.argv[2] === 'cut'
const loud = ['"failure"', '97%', '"by":"sam"', 'unauthorized']
let n = 0
http.createServer((q, r) => {
  let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => {
    if (q.method === 'GET') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ data: [{ type: 'model', id: 'claude-haiku-5-5', display_name: 'Haiku', created_at: '2026-01-01T00:00:00Z', max_input_tokens: 200000, max_tokens: 64000 }], has_more: false })) }
    const last = JSON.stringify(JSON.parse(b).messages.at(-1)).replaceAll('\\"', '"')
    const finding = loud.some((w) => last.includes(w))
    const text = !always && finding ? 'Something is wrong, look at it.' : 'Nothing to report.'
    console.log(++n, text); r.writeHead(200, { 'content-type': 'text/event-stream' })
    const e = (type, x) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...x })}\n\n`)
    e('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } } })
    e('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }); e('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }); e('content_block_stop', { index: 0 })
    e('message_delta', { delta: { stop_reason: cut && finding ? 'max_tokens' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }); e('message_stop', {}); r.end()
  })
}).listen(+process.env.PORT, '127.0.0.1')
