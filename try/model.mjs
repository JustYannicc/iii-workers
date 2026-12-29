// A made-up Claude on loopback: "slow" takes 15 s, "epic" 40 s, anything else answers at once. model.mjs PORT
import { createServer } from 'node:http'
const text = (c) => (typeof c === 'string' ? c : (c ?? []).map((b) => b.text ?? '').join(' '))
createServer(async (req, res) => {
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET') return json({ data: [{ id: 'claude-made-up', max_input_tokens: 200_000, max_tokens: 64_000 }] })
  let raw = ''; for await (const part of req) raw += part
  if (req.url.endsWith('/count_tokens')) return json({ input_tokens: 1200 })
  const body = JSON.parse(raw), said = body.messages.filter((m) => m.role === 'user').map((m) => text(m.content)).filter((t) => !/^\s*(<\w+>|NOTE:)/.test(t))
  const ask = said.at(-1) ?? '', naming = ask.startsWith('First message:')
  const answer = naming ? '{"title":"The orchard","description":"A made-up chat."}' : `You wrote: "${ask.slice(0, 80)}". That is all.`
  const usage = { input_tokens: 1200, output_tokens: 20 }, head = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model }
  if (!body.stream) return json({ ...head, content: [{ type: 'text', text: answer }], stop_reason: 'end_turn', usage })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message: { ...head, content: [], stop_reason: null, usage } }); send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  // "Tell SESSION: WORDS" is an agent that writes to another chat, with the tool it was given.
  const order = /^Tell (\S+): (.+)$/.exec(ask.trim()), done = JSON.stringify(body.messages.at(-1)).includes('"tool_result"')
  if (order && !done) {
    console.log('tools:', (body.tools ?? []).map((t) => t.name).join(' '))
    const own = body.tools?.find((t) => /harness.{1,2}send$/.test(t.name)), payload = { session_id: order[1], message: order[2] }
    const input = own ? payload : { function: 'harness::send', function_id: 'harness::send', payload }
    send('content_block_stop', { index: 0 }); send('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: own?.name ?? 'agent_call', input: {} } })
    send('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }); send('content_block_stop', { index: 1 })
    send('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage }); send('message_stop', {}); return res.end()
  }
  const words = answer.match(/\S+\s*/g), pause = naming ? 0 : /\bepic\b/.test(ask) ? 40_000 : /\bslow\b/.test(ask) ? 15_000 : 0
  for (const word of words) { if (res.destroyed) return; send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } }); await new Promise((r) => setTimeout(r, pause / words.length)) }
  send('content_block_stop', { index: 0 }); send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }); send('message_stop', {}); res.end()
}).listen(Number(process.argv[2]), '127.0.0.1')
