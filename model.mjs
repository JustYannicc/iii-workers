// A made-up model behind OpenAI's address: it lists one name and answers every question with one line.
import { createServer } from 'node:http'
createServer((req, res) => {
  if (req.method === 'GET') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-5.2', object: 'model', created: 1, owned_by: 'openai' }] })) }
  let body = ''; req.on('data', (part) => { body += part })
  req.on('end', async () => {
    const asked = JSON.parse(body || '{}'), text = 'The roses, twice a week.', usage = { prompt_tokens: 9, completion_tokens: 6, total_tokens: 15 }
    console.log(new Date().toISOString(), req.url, asked.model, 'stream', asked.stream)
    // "slowly" in the last message: the agent is busy for a while, so what comes next waits.
    const last = (asked.messages ?? []).filter((m) => m.role === 'user').at(-1)
    if (JSON.stringify(last ?? '').includes('slowly')) await new Promise((r) => setTimeout(r, 14000))
    const base = { id: 'c1', created: 1, model: asked.model ?? 'gpt-5.2' }
    if (!asked.stream) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage })) }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const say = (delta, finish_reason = null, more = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], ...more })}\n\n`)
    say({ role: 'assistant', content: '' }); say({ content: text }); say({}, 'stop')
    res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [], usage })}\n\n`); res.end('data: [DONE]\n\n')
  })
}).listen(27650, '127.0.0.1')
