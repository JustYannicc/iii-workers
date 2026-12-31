// A made-up OpenAI server on loopback: no account, no cost. A task with "touch" calls the shell once, everything else gets a sentence.
import { createServer } from 'node:http'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(' '))
createServer(async (req, res) => {
  let raw = ''; for await (const part of req) raw += part
  const json = (body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  if (req.method === 'GET') return json({ object: 'list', data: [{ id: 'gpt-6.3-astra', object: 'model', owned_by: 'made-up' }] })
  const body = JSON.parse(raw), usage = { prompt_tokens: 1200, completion_tokens: 60, total_tokens: 1260 }
  const said = body.messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n')
  const call = body.tools?.length && /touch/.test(said) && body.messages.at(-1).role !== 'tool'
  console.log(new Date().toISOString(), body.messages.length, body.tools?.map((t) => t.function.name).join(' '), call ? 'CALL' : 'text')
  await sleep(4000)
  if (!body.stream) return json({ id: 'x', object: 'chat.completion', model: body.model, usage, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'A short title' } }] })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (choices, more = {}) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: body.model, choices, ...more })}\n\n`)
  const shell = { function: 'shell::exec', description: 'Mark it as checked', payload: { command: 'touch', args: ['checked'] } }
  if (call) send([{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: body.tools[0].function.name, arguments: JSON.stringify(shell) } }] } }])
  else send([{ index: 0, delta: { role: 'assistant', content: 'The harbour ferry runs every hour from May on.' } }])
  send([{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }]); send([], { usage }); res.end('data: [DONE]\n\n')
}).listen(27650, '127.0.0.1')
