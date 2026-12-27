// A model that does as it is told: "run: <command>" in the person's last message becomes a call of the shell tool, anything else a word.
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const text = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join('\n'))
createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d)).on('end', () => {
    if (req.method === 'GET') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'm', object: 'model' }] }))
    const ask = JSON.parse(body)
    const at = ask.messages.findLastIndex((m) => m.role === 'user')
    const run = [...text(ask.messages[at]?.content).matchAll(/run: ([^\n"<]+)/g)].at(-1)?.[1]?.trim()
    const answered = ask.messages.slice(at + 1).some((m) => m.role === 'tool')
    const tools = (ask.tools ?? []).map((t) => t.function?.name)
    const shell = tools.find((n) => ['bash', 'shell'].includes(n))
    const helper = tools.find((n) => ['task', 'subagent'].includes(n))
    const sends = text(ask.messages[at]?.content).includes('sub-agent') && helper
    appendFileSync(process.env.MODEL_LOG, JSON.stringify({ url: req.url, run, answered, tools, last: ask.messages.at(-1) }).slice(0, 3000) + '\n')
    const delta = run && sends && !answered
      ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: helper, arguments: JSON.stringify({ description: 'As told', prompt: `run: ${run}`, subagent_type: 'general', agent: 'general' }) } }] }
      : run && shell && !answered
      ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: shell, arguments: JSON.stringify({ command: run, description: 'As told' }) } }] }
      : { role: 'assistant', content: 'Done.' }
    const chunk = (d, reason) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: d, finish_reason: reason }] })}\n\n`
    if (ask.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(chunk(delta, null) + chunk({}, delta.tool_calls ? 'tool_calls' : 'stop') + `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`)
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
    }
  })
}).listen(18080, '127.0.0.1')
