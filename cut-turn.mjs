// Only the harness starts again while the model answers: does the turn go on and finish its answer?
// node cut-turn.mjs ENGINE_URL LABEL
import { registerWorker } from 'iii-sdk'

const [url, label] = process.argv.slice(2)
if (!/^ws:\/\/(127\.0\.0\.1|localhost):/.test(url ?? '')) throw new Error('a scratch engine on this machine only')
const iii = registerWorker(url, { workerName: 'cut-turn' })
const call = (function_id, payload, timeoutMs = 60_000) => iii.call({ function_id, payload, timeoutMs })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await what().catch(() => false)) return true; await wait(200) } return false }
setTimeout(() => { console.log('gave up after 12 minutes'); process.exit(1) }, 720_000)

const { models } = await call('router::models::list', {})
const model = models.find((m) => m.id === 'gpt-6-luna') ?? models[0]
const replies = async (id) => (await call('session::messages', { session_id: id })).messages.filter((e) => e.message?.role === 'assistant')
const status = async (id) => (await call('harness::status', { session_id: id })).status
let went = 0
// First restarts while the model is silent: the router hears that its reader is gone only when it has a piece
// of the answer to pass on, so it still runs the old request when the harness asks again. Then restarts while
// text comes, where it is a matter of luck which of the two is faster.
const SILENT = 'silence'
const AFTER = [SILENT, SILENT, SILENT, SILENT, 1_500, 5_000, 10_000, 1_500, 5_000, 10_000, 1_500, 5_000, 10_000]
const good = { silent: 0, text: 0 }
for (const after of AFTER) {
  const silent = after === SILENT
  const ask = silent ? 'Tell me which trees grow well next to the garden gate, with a silence' : 'Tell me which trees grow well next to the garden gate, slow please'
  const id = `cut-${Date.now().toString(36)}`
  await call('harness::send', {
    session_id: id, model: model.id, provider: model.provider, idempotency_key: id,
    message: { role: 'user', content: [{ type: 'text', text: ask }], timestamp: Date.now() },
  })
  const answering = await until(async () => JSON.stringify((await replies(id)).map((e) => e.message.content)).length > 60, 30_000)
  await wait(silent ? 800 : after)
  const before = await status(id).catch(() => '?')
  const t = Date.now()
  await call('compose::restart', { worker: 'harness' }).catch((e) => console.log(`${label} | restart: ${String(e.message ?? e).slice(0, 120)}`))
  await until(async () => ['completed', 'failed', 'cancelled'].includes(await status(id)), 80_000)
  const ended = await status(id).catch(() => '?')
  const all = await replies(id)
  const whole = all.some((e) => JSON.stringify(e.message.content).includes('- three'))
  const errors = all.map((e) => e.message.error_message ?? e.message.error).filter(Boolean)
  if (answering && before === 'running' && ended === 'completed' && whole) { went++; good[silent ? 'silent' : 'text']++ }
  console.log(`${label} | restart ${silent ? 'while the model is silent' : `${after} ms into the answer`} | answering ${answering} (${before}) | then ${ended} after ${Date.now() - t} ms | whole answer: ${whole} | replies: ${all.length} | ${JSON.stringify(errors).slice(0, 200)}`)
}
console.log(`${label} | cut turns that went on and finished: ${went} of ${AFTER.length} (${good.silent} of 4 in the silence, ${good.text} of 9 while text came)`)
process.exit(0)
