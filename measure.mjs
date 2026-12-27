// How long a long chat waits for its summary, and what the summary costs, with the summary written when it is due
// ("off") and beside the turn ("on"). A harness without `compaction` in its Chat settings only runs "off".
// node measure.mjs ENGINE_URL LABEL FOLDER
import { readFileSync, writeFileSync } from 'node:fs'
import { registerWorker } from 'iii-sdk'

const [url, label, folder] = process.argv.slice(2)
if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url ?? '')) throw new Error('a scratch engine on this machine only')
const LIMIT = 60_000, CHUNK = 'A made-up line of a long file. '.repeat(1_000) // about 7,700 tokens
const iii = registerWorker(url, { workerName: 'long-try' })
const call = (function_id, payload = {}, timeoutMs = 60_000) => iii.call({ function_id, payload, timeoutMs })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const line = (text) => console.log(`${label} | ${text}`)
const stamp = Date.now().toString(36)
iii.registerFunction('long-try::read', async () => ({ text: CHUNK }), { description: 'Reads a long file' })
setTimeout(() => { line('gave up after 4 minutes'); process.exit(1) }, 4 * 60_000).unref()

const status = (id) => call('harness::status', { session_id: id, verbose: true })
const entries = async (id) => (await call('session::messages', { session_id: id, include_custom: true, limit: 500 })).messages
const model = (await call('router::models::list')).models.find((m) => m.id.includes('gpt-6-luna'))
/** Send and wait for the turn's end; `ms` is the whole time the person can't have the next answer. */
const turn = async (id, n, steps = 0, text = CHUNK) => {
  const from = Date.now()
  await call('harness::send', { session_id: id, model: model.id, provider: model.provider, idempotency_key: `${id}-${n}`, message: { role: 'user', content: [{ type: 'text', text: `long-try tag=${id} steps=${steps}\n${text}` }], timestamp: from }, options: { functions: { allow: ['long-try::*'] }, max_turns: 60 } })
  await wait(200)
  for (;;) {
    const s = await status(id)
    if (['completed', 'failed', 'cancelled'].includes(s.status)) {
      if (s.status !== 'completed') throw new Error(`${id}: turn ${n} ${s.status}: ${s.result_error}`)
      return { n, ms: Date.now() - from, context: s.context?.total }
    }
    await wait(50)
  }
}
const requests = (id) => readFileSync(`${folder}/model.log`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.tag === id)
const report = async (what, id, turns) => {
  const all = requests(id), ended = all.filter((r) => r.phase === 'end'), sum = (kind, field) => ended.filter((r) => r.kind === kind).reduce((n, r) => n + r[field], 0)
  const records = (await entries(id)).filter((e) => e.custom?.custom_type === 'compaction').map((e) => e.custom.data)
  const out = { what, turns, longest_ms: Math.max(...turns.map((t) => t.ms)), all_ms: turns.reduce((n, t) => n + t.ms, 0), summaries_asked: all.filter((r) => r.kind === 'summary' && r.phase === 'start').length, summaries_used: records.length, records: records.map(({ trigger, context_before, context_after }) => ({ trigger, context_before, context_after })), summary_tokens_in: sum('summary', 'prompt_tokens'), summary_tokens_cached: sum('summary', 'cached_tokens'), summaries_inside: ended.filter((r) => r.kind === 'summary' && r.inside).length, summary_tokens_out: sum('summary', 'completion_tokens'), reply_tokens_in: sum('reply', 'prompt_tokens') }
  results.push(out)
  line(`${what}: longest turn ${(out.longest_ms / 1000).toFixed(1)} s, all ${(out.all_ms / 1000).toFixed(1)} s; summaries ${out.summaries_asked} asked, ${out.summaries_used} used; summary tokens ${out.summary_tokens_in} in (${out.summary_tokens_cached} cached, ${out.summaries_inside} inside the chat), ${out.summary_tokens_out} out; replies ${out.reply_tokens_in} in`)
}
const results = []
const settings = await call('harness::chat-settings::get')
const modes = 'compaction' in settings ? ['off', 'on'] : ['off']
for (const mode of modes) {
  await call('harness::chat-settings::set', { patch: { autocompact: { mode: 'tokens', tokens: LIMIT }, ...(modes.length > 1 ? { compaction: { background: mode === 'on' } } : {}) } })
  await wait(1_500)
  // Four chats of their own at once: the made-up model answers each on a timer, so none slows another.
  const between = async (pause) => { // Ten messages of about 7,700 tokens, the person writes for `pause` between them.
    const id = `between-${mode}-${pause / 1000}-${stamp}`, turns = []
    for (let n = 1; n <= 10; n++) { turns.push(await turn(id, n)); await wait(pause) }
    await report(`${mode}, ten messages, ${pause / 1000} s between them`, id, turns)
  }
  const inside = async () => { // One message whose turn reads twelve long files.
    const id = `inside-${mode}-${stamp}`, turns = [await turn(id, 1, 12, 'Read them all.')]
    await wait(6_500)
    await report(`${mode}, one turn with twelve large results`, id, turns)
  }
  const unused = async () => { // The chat ends just below the limit.
    const id = `unused-${mode}-${stamp}`, turns = []
    for (let n = 1; n <= 7; n++) turns.push(await turn(id, n, 0, n === 7 ? CHUNK.slice(0, 20_000) : CHUNK))
    await wait(6_500)
    await report(`${mode}, a chat that ends at ${turns.at(-1).context} tokens`, id, turns)
  }
  await Promise.all([between(0), between(3_000), inside(), unused()])
}
writeFileSync(`${folder}/results.json`, JSON.stringify(results, null, 1))
process.exit(0)
