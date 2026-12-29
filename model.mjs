// A made-up Claude on loopback. The first chat's third answer bills 214,000 tokens, written to the five-minute cache.
// Every request is a line of JSON: what it asked for and whether a summary of the chat rode in its system prompt.
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const [port, log] = process.argv.slice(2)
const text = (c) => (typeof c === 'string' ? c : (c ?? []).map((b) => b.text ?? '').join(' '))
const SUMMARY = `## Goal\n- Move the warehouse\n\n## Constraints & Preferences\n- (none)\n\n## Progress\n### Done\n- Plan written\n\n### In Progress\n- (none)\n\n### Blocked\n- (none)\n\n## Key Decisions\n- Three waves\n\n## Actions Taken\n- (none)\n\n## Next Steps\n- Tell the drivers\n\n## Critical Context\n- (none)\n\n## Relevant Files\n- (none)`
createServer(async (req, res) => {
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET') return json({ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', max_input_tokens: 1_000_000, max_tokens: 64_000 }], has_more: false })
  let raw = ''
  for await (const part of req) raw += part
  const body = JSON.parse(raw), system = text(body.system), said = body.messages.filter((m) => m.role === 'user').flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.map((b) => b.text ?? ''))), last = said.findLast((t) => t && !t.startsWith('NOTE:')) ?? ''
  if (req.url.includes('count_tokens')) return json({ input_tokens: Math.ceil(raw.length / 4) })
  const kind = /anchored summary/.test(system) ? 'summary' : /First message:/.test(last) ? 'title' : 'reply'
  appendFileSync(log, `${JSON.stringify({ kind, last: last.slice(0, 60), messages: body.messages.length, summarised: system.includes('# Conversation summary') })}\n`)
  await new Promise((r) => setTimeout(r, kind === 'summary' ? 2_500 : 300))
  const big = /third question/.test(last) || /keep it whole/.test(last)
  const answer = kind === 'summary' ? SUMMARY : kind === 'title' ? JSON.stringify({ title: 'Warehouse move', description: 'Made up' }) : `Answer to: ${last.slice(0, 40)}`
  const usage = { input_tokens: big ? 4 : 900, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: big ? 213_996 : 0, cache_creation: { ephemeral_5m_input_tokens: big ? 213_996 : 0, ephemeral_1h_input_tokens: 0 } }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage } })
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: answer } })
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: big ? 2_000 : 40 } })
  send('message_stop', {}); res.end()
}).listen(Number(port), '127.0.0.1')
