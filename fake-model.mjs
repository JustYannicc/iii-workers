// A made-up OpenAI and Anthropic server on loopback: no account, no cost, the same answer every time.
// What the last message says picks the answer: "slow" streams for about 20 s, "long" writes 60
// paragraphs, "code" and "table" write those, "error" fails with a 500, "limit" with a 429.
// It calls functions too: "ask me" asks a question, "run it" runs `date` in the shell, "subagent" starts
// one, and `call FUNCTION {JSON}` calls whatever you name. After the result it says what came back.
import { createServer } from 'node:http'

const port = Number(process.argv[2])
// Enough of them that the model picker's list has to scroll.
const MODELS = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.2', 'gpt-5.1', 'gpt-5-mini', 'gpt-5-nano']
const CLAUDE = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(' '))

function answer(ask) {
  if (/\bcode\b/i.test(ask)) return 'Here is a small function:\n\n```ts\nexport const add = (a: number, b: number) => a + b\n```\n\nIt adds two numbers.'
  if (/\btable\b/i.test(ask)) return '| Fruit | Count |\n| --- | --- |\n| Apples | 3 |\n| Pears | 5 |\n\nThat is all of it.'
  if (/\blong\b/i.test(ask)) return Array.from({ length: 60 }, (_, i) => `**Part ${i + 1}.** The garden has a red gate, a stone path and an old pear tree that somebody planted a long time ago.`).join('\n\n')
  return `This is the made-up model. You wrote: "${ask.slice(0, 200)}"\n\n- one\n- two\n- three`
}

function functionCall(ask) {
  const named = /^call\s+([\w-]+(?:::[\w-]+)+)\s*(\{[\s\S]*\})?\s*$/.exec(ask)
  if (named) return { function: named[1], description: `Call ${named[1]}`, payload: JSON.parse(named[2] ?? '{}') }
  if (/\bask me\b/i.test(ask))
    return { function: 'harness::ask', description: 'Ask which tree to plant', payload: { questions: [{ header: 'Tree', question: 'Which tree should go by the gate?', options: [{ label: 'Pear', description: 'Flowers in April' }, { label: 'Plum', description: 'Fruit in August' }] }] } }
  if (/\brun it\b/i.test(ask)) return { function: 'shell::exec', description: 'Look at the clock', payload: { command: 'date' } }
  if (/\bsubagent\b/i.test(ask)) return { function: 'harness::spawn', description: 'Count the pears', payload: { task: 'Count the pears, slow and careful' } }
}

async function asClaude(res, json, body, { text, call, usage, pause }) {
  const block = call ? { type: 'tool_use', id: `toolu_${Date.now().toString(36)}`, name: body.tools?.[0].name, input: call } : { type: 'text', text }
  const message = { id: 'msg_scratch', type: 'message', role: 'assistant', model: body.model }
  const count = { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens }
  const stop_reason = call ? 'tool_use' : 'end_turn'
  if (!body.stream) return json(200, { ...message, content: [block], stop_reason, usage: count })
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message: { ...message, content: [], stop_reason: null, usage: { ...count, output_tokens: 1 } } })
  send('content_block_start', { index: 0, content_block: call ? { ...block, input: {} } : { type: 'text', text: '' } })
  const parts = call ? [JSON.stringify(call)] : (text.match(/\S+\s*/g) ?? [text])
  for (const part of parts) {
    if (res.destroyed) return
    send('content_block_delta', { index: 0, delta: call ? { type: 'input_json_delta', partial_json: part } : { type: 'text_delta', text: part } })
    await sleep(pause ? pause / parts.length : 15)
  }
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: count })
  send('message_stop', {})
  res.end()
}

let failing = false
let macs = 0
createServer(async (req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'GET' && req.url.startsWith('/anthropic/')) return json(200, { data: CLAUDE.map((id) => ({ id, max_input_tokens: 200_000, max_tokens: 64_000 })) })
  if (req.method === 'GET' && req.url.endsWith('/models')) return json(200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model' })) })
  let raw = ''
  for await (const part of req) raw += part
  // `POST /control {"fail":true}`: every answer fails until it is switched off.
  if (req.url === '/control') { failing = JSON.parse(raw).fail === true; return json(200, { failing }) }
  const body = raw ? JSON.parse(raw) : {}
  if (req.url.endsWith('/messages/count_tokens')) return json(200, { input_tokens: 1200 })
  const claude = req.url.endsWith('/messages')
  if (!claude && !req.url.endsWith('/chat/completions')) return json(404, { error: { message: 'not in the made-up model' } })
  // The harness adds blocks of its own as user messages, and asks for a title in a call of its own.
  // Anthropic sends a function's result as a user message; read it as OpenAI's role "tool".
  const messages = (body.messages ?? []).flatMap((m) => {
    const results = Array.isArray(m.content) ? m.content.filter((p) => p.type === 'tool_result') : []
    const rest = results.length ? m.content.filter((p) => p.type !== 'tool_result') : m.content
    return [...results.map((r) => ({ role: 'tool', content: r.content })), ...(results.length && !rest.length ? [] : [{ ...m, content: rest }])]
  })
  const said = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content))
  const naming = /^First message:\n<<<\n([\s\S]*?)\n>>>/.exec(said.at(-1) ?? '')?.[1]
  const ask = naming ?? said.findLast((text) => !/^(<\w+>|NOTE: the session context)/.test(text.trim())) ?? ''
  console.log(new Date().toISOString(), body.model, naming === undefined ? "chat " : "title", `effort=${body.output_config?.effort ?? body.reasoning_effort ?? 'none'}`, JSON.stringify(ask.slice(0, 120)))
  const title = ask.replace(/\s+/g, ' ').trim()
  if (naming === undefined && failing) return json(400, { error: { message: 'made-up failure', type: 'invalid_request_error' } })
  if (naming === undefined && /\berror\b/i.test(ask)) return json(500, { error: { message: 'made-up failure', type: 'server_error' } })
  if (naming === undefined && /\blimit\b/i.test(ask)) return json(429, { error: { message: 'made-up limit', type: 'usage_limit_reached', resets_in_seconds: 3600 } })
  const last = messages.findLastIndex((m) => m.role === 'tool')
  const returned = last > messages.findLastIndex((m) => m.role === 'user' && textOf(m.content).includes(ask)) ? textOf(messages[last].content) : undefined
  let call
  // A chat for a picture: the agent starts the tests, waits for them, says what only the person can do, and says so.
  const mac = /^Run the iPhone tests$/i.test(ask.trim())
  const done = messages.slice(messages.findLastIndex((m) => m.role === 'user' && textOf(m.content).includes(ask))).filter((m) => m.role === 'tool').length
  // A job's id is used up: each chat's tests get one of their own.
  if (mac && naming === undefined && done === 0) macs++
  const MAC = [
    { function: 'shell::exec_bg', description: 'Start the iPhone tests', payload: { job_id: `iphone-tests-${macs}`, command: '/tmp/iphone-tests' } },
    { function: 'harness::observe', description: 'Wait for the iPhone tests', payload: { function_id: 'shell::on-job-finished', args: { job_id: `iphone-tests-${macs}` }, lifecycle: { expires_in_ms: 3_600_000 } } },
    { function: 'harness::waiting::needs-person', description: 'Say what the tests need', payload: { what: 'Wake the Mac' } },
  ]
  const step = naming === undefined && mac && body.tools?.length ? MAC[done] : undefined
  if (step) call = step
  else try {
    if (naming === undefined && returned === undefined && body.tools?.length) call = functionCall(ask.trim())
  } catch (error) {
    return json(400, { error: { message: `made-up model: that is not JSON (${error.message})`, type: 'invalid_request_error' } })
  }
  let text = answer(ask)
  if (naming !== undefined) text = JSON.stringify({ title: mac ? 'iPhone tests' : /^call /.test(title) ? `About: ${title.slice(0, 45)}` : title.replace(/, slow$/, '').slice(0, 45), description: `A made-up chat that began with: ${title.slice(0, 120)}` })
  else if (returned !== undefined) text = `The function answered:\n\n\`\`\`\n${returned.slice(0, 600)}\n\`\`\``
  if (naming === undefined && mac) text = "The iPhone tests are ready, but they need the Mac and it's asleep. Wake it and I go on by myself, you don't have to write anything."
  else if (naming === undefined && /iphone-tests/.test(ask)) text = 'The Mac is awake and the tests ran: all 48 pass.'
  const usage = { prompt_tokens: 1200, completion_tokens: Math.ceil(text.length / 4), total_tokens: 1200 + Math.ceil(text.length / 4) }
  if (claude) return asClaude(res, json, body, { text, call, usage, pause: /\bslow\b/i.test(ask) ? 20000 : 0 })
  const base = { id: 'chatcmpl-scratch', created: Math.floor(Date.now() / 1000), model: body.model }
  if (!body.stream) return json(200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage })
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (choices, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`)
  if (call) {
    send([{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${Date.now().toString(36)}`, type: 'function', function: { name: body.tools[0].function.name, arguments: JSON.stringify(call) } }] }, finish_reason: null }])
    send([{ index: 0, delta: {}, finish_reason: 'tool_calls' }])
    send([], { usage })
    return res.end('data: [DONE]\n\n')
  }
  const words = text.match(/\S+\s*/g) ?? [text]
  const pause = /\bslow\b/i.test(ask) ? 20000 / words.length : 15
  let sent = 0
  for (const word of words) {
    if (res.destroyed) return
    send([{ index: 0, delta: { content: word }, finish_reason: null }])
    // "silence": a model that thinks for 15 s in the middle and sends nothing at all, no ping either.
    await sleep(++sent === 14 && /\bsilence\b/i.test(ask) ? 15_000 : pause)
  }
  send([{ index: 0, delta: {}, finish_reason: 'stop' }])
  send([], { usage })
  res.end('data: [DONE]\n\n')
}).listen(port, '127.0.0.1', () => console.log(`made-up model on 127.0.0.1:${port}`))
