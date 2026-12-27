// A made-up model for a real Codex: what it does follows from the person's words. model.mjs PORT LOG
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const [port, log] = process.argv.slice(2)
const option = (label, description) => ({ label, description })
const REVIEW = JSON.stringify({ findings: [{ title: 'The greeting has no name', body: 'greet.txt says only "hi". Say whom it greets.', confidence_score: 0.9, priority: 1, code_location: { absolute_file_path: `${process.cwd()}/greet.txt`, line_range: { start: 1, end: 1 } } }], overall_correctness: 'patch is incorrect', overall_explanation: 'One thing to fix before this goes in.', overall_confidence_score: 0.8 })
const say = (text) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', annotations: [], text }] })
const call = (name, args) => ({ type: 'function_call', call_id: `call_${Date.now()}`, name, arguments: JSON.stringify(args) })
function next(body) {
  if (body.text?.format?.schema) return say('{}')
  const all = JSON.stringify(body.input), users = body.input.map((i, n) => [i, n]).filter(([i]) => i.role === 'user')
  const at = users.at(-1)?.[1] ?? 0, last = JSON.stringify(body.input[at] ?? ''), outputs = (from) => body.input.slice(from).filter((i) => i.type === 'function_call_output'), done = outputs(at)
  if (last.includes('Which store')) return done.length ? say(/Postgres/.test(JSON.stringify(done)) ? 'Postgres it is. I start with the tables.' : 'I got no answer, so I take SQLite.') : call('request_user_input', { questions: [
    { id: 'store', header: 'Store', question: 'Where should the bookings be kept?', options: [option('SQLite (Recommended)', 'One file beside the app.'), option('Postgres', 'A server of its own, for many people at once.')] },
    { id: 'old', header: 'Old bookings', question: 'What happens to the old bookings?', options: [option('Bring them along', 'Read them from the old file once.'), option('Start empty', 'The old file stays where it is.')] }] })
  if (all.includes('Have a helper')) return [call('spawn_agent', { task_name: 'release_notes', message: 'Write the notes.', fork_turns: 'none' }), call('wait_agent', { timeout_ms: 60_000 }), say('The release notes are written.')][Math.min(outputs(0).length, 2)]
  if (all.includes('Write the notes')) return outputs(0).length ? say('The notes are in notes.txt.') : call('exec_command', { cmd: 'echo "Bookings have a home now." > notes.txt', sandbox_permissions: 'require_escalated', justification: 'May I write the notes?' })
  if (/review/i.test(last)) return say(REVIEW)
  if (last.includes('the move')) return say('First the tables, then the old bookings, then the switch. Shall I begin?')
  return say('Done.')
}
createServer(async (req, res) => {
  if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":[],"models":[]}') }
  let raw = ''; for await (const part of req) raw += part
  const body = JSON.parse(raw), item = { id: `i_${Date.now()}`, status: 'completed', ...next(body) }
  if (item.type === 'function_call') { const group = body.tools.find((t) => t.tools?.some((own) => own.name === item.name)); if (group) item.namespace = group.name }
  appendFileSync(log, `${JSON.stringify({ last: JSON.stringify(body.input.at(-1)).slice(0, 200), does: item.name ?? item.content[0].text.slice(0, 80), tools: body.tools?.map((t) => t.name ?? t.type) })}\n`)
  await new Promise((r) => setTimeout(r, 400))
  const usage = { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`)
  send('response.created', { response: { id: 'r', status: 'in_progress', output: [] } }); send('response.output_item.done', { output_index: 0, item }); send('response.completed', { response: { id: 'r', status: 'completed', output: [item], usage } }); res.end()
}).listen(Number(port), '127.0.0.1')
