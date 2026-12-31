// A made-up model for a look at the page: "slow …" answers for 20 seconds, "hold it" asks to run something, anything else gets a short answer.
import { createServer } from 'node:http'
const words = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(' '))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const LONG = `rsync --archive --delete --exclude node_modules ${Array.from({ length: 40 }, (_, i) => `/work/harbor/packages/part-${i}/src`).join(' ')} /backup/harbor/`
createServer(async (req, res) => {
  const json = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET') return json({ object: 'list', data: [{ id: 'gpt-6.3-astra', object: 'model' }] })
  let raw = ''; for await (const part of req) raw += part
  const { messages = [], tools, stream, model } = raw ? JSON.parse(raw) : {}
  const theirs = messages.map((m) => ({ role: m.role, text: words(m.content).replace(/\s*NOTE: today is [^\n]*? gives another date for today\./g, '').trim() })).filter((m) => m.text || m.role !== 'user')
  const naming = /^First message:\n<<<\n([\s\S]*?)\n>>>/.exec(theirs.findLast((m) => m.role === 'user')?.text ?? '')?.[1]
  const at = theirs.findLastIndex((m) => m.role === 'user' && !/^<\w+>/.test(m.text)), ask = theirs[at]?.text ?? ''
  const call = naming === undefined && tools?.length && !theirs.slice(at).some((m) => m.role === 'tool') && /^hold it/.test(ask)
  const text = naming === undefined ? 'This is the made-up model. The harbour has three cranes, and one of them is red.' : JSON.stringify({ title: naming.slice(0, 40), description: 'A made-up chat' })
  console.log(naming === undefined ? 'chat ' : 'title', call ? 'call' : 'text', JSON.stringify(ask.slice(0, 60)))
  const base = { id: 'made-up', created: Math.floor(Date.now() / 1000), model }, usage = { prompt_tokens: 1200, completion_tokens: 20, total_tokens: 1220 }
  if (!stream) return json({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (choices, more = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...more })}\n\n`)
  // Long enough to open a panel before the call is held.
  if (call) await sleep(6000)
  if (call) send([{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${Date.now().toString(36)}`, type: 'function', function: { name: tools[0].function.name, arguments: JSON.stringify({ function: 'shell::exec', description: 'Copy the packages', payload: { command: LONG } }) } }] }, finish_reason: null }])
  else for (const word of text.match(/\S+\s*/g)) { if (res.destroyed) return; send([{ index: 0, delta: { content: word }, finish_reason: null }]); await sleep(/\bslow\b/i.test(ask) && naming === undefined ? 1300 : 10) }
  send([{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }]); send([], { usage }); res.end('data: [DONE]\n\n')
}).listen(27632, '127.0.0.1', () => console.log('made-up model is up'))
