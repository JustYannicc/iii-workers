// What becomes of a call that waits for a person's yes when the harness restarts.
// KNOWN=hang,twice node held.mjs ENGINE_URL LABEL FOLDER [CASES]
// FOLDER holds the made-up model's model.log and takes details.jsonl. What is printed says only which case and try
// went as expected; what exactly was seen stands in details.jsonl.
//
// KNOWN names faults that still show. A fault that is named has to show ("known"), one that is not has to be gone:
//   hang   the harness is killed while an allowed call runs: the call ran once, but its turn waits forever (case 5)
//   twice  one call is held while the next is still being checked, the harness restarts: the first has two cards (case D)
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { registerWorker } from 'iii-sdk'

const [url, label, folder, only] = process.argv.slice(2)
if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url ?? '')) throw new Error('a scratch engine on this machine only')
const wanted = only ? new Set(only.split(',')) : null
const FAULTS = ['hang', 'twice']
const known = new Set((process.env.KNOWN ?? '').split(',').filter(Boolean))
for (const name of known) if (!FAULTS.includes(name)) throw new Error(`KNOWN takes ${FAULTS.join(' and ')}, not ${name}`)
const iii = registerWorker(url, { workerName: 'held-try' })
const call = (function_id, payload = {}, timeoutMs = 20_000) => iii.call({ function_id, payload, timeoutMs })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms, every = 150) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await Promise.resolve().then(what).catch(() => false); if (v) return v; await wait(every) } return false }
const short = (v, n = 220) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return (s ?? 'nothing').slice(0, n) }
const line = (text) => console.log(`${label} | ${text}`)
const keep = (entry) => appendFileSync(`${folder}/details.jsonl`, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
const stamp = Date.now().toString(36)
// `3-down-2-STAMP` is case 3 (down), try 2.
const where = (id) => { const [name, ...rest] = id.replace(`-${stamp}`, '').split('-'), nth = /^\d+$/.test(rest.at(-1) ?? '') ? rest.pop() : ''; return `case ${name}${rest.length ? ` (${rest.join(' ')})` : ''}${nth && `, try ${nth}`}` }
setTimeout(() => { line('gave up after 40 minutes'); process.exit(1) }, 40 * 60_000).unref()

// Each try ends as one of these; of several checks the worst counts.
const SAYS = { good: 'as expected', known: 'a known fault, as expected', gone: 'a known fault is gone: take it out of KNOWN', bad: 'not as expected' }
const verdicts = new Map()
const mark = (verdict, id, what) => { keep({ verdict, id, what }); const all = Object.keys(SAYS), now = verdicts.get(id) ?? 'good'; verdicts.set(id, all[Math.max(all.indexOf(now), all.indexOf(verdict))]) }
const told = new Set()
const tell = () => { for (const [id, verdict] of verdicts) if (!told.has(id)) { told.add(id); line(`${where(id)}: ${SAYS[verdict]}`) } }
const check = (id, what, ok) => mark(ok ? 'good' : 'bad', id, what)
const judge = (fault, id, { good, faulty }, what, instead) => {
  if (known.has(fault)) mark(faulty ? 'known' : good ? 'gone' : 'bad', id, faulty ? instead : what)
  else mark(good ? 'good' : 'bad', id, what)
}

// The made-up function: it is counted each time it starts, and everything ends the moment that is once too often.
const runs = [], yeses = new Map()
const count = (key) => runs.filter((r) => r.key === key && r.run === 'start').length
const note = (entry) => { runs.push(entry); keep(entry) }
const write = async ({ mark: key, ms = 0 }) => {
  const said = yeses.get(key) ?? 0
  note({ key, run: 'start', yeses: said })
  if (count(key) > said) { mark('bad', key.split('/')[0], 'the function ran once too often'); tell(); process.exit(1) }
  await wait(ms)
  note({ key, run: 'end' })
  return { ok: true, wrote: key }
}
iii.registerFunction('held-try::write', write, { description: 'Writes a line to a file' })
iii.registerFunction('held-try::second', write, { description: 'Writes a line to a file, after a slow check' })

// A slow check in front of `held-try::second`, once per chat, for case D.
const checked = new Set()
let inCheck = () => {}
iii.registerFunction('held-try::slow-check', async ({ session_id }) => {
  if (!checked.has(session_id)) { checked.add(session_id); inCheck(); await wait(12_000) }
  return { decision: 'continue' }
})
iii.observe({ function_id: 'harness::hook::on-pre-call', args: { functions: ['held-try::second'], priority: -10, timeout_ms: 30_000 } }, 'held-try::slow-check')

const ENDED = ['completed', 'failed', 'cancelled']
const status = async (id) => (await call('harness::status', { session_id: id, verbose: true })) ?? {}
const ended = (id, ms = 60_000) => until(async () => { const s = (await status(id)).status; return ENDED.includes(s) && s }, ms)
const entries = async (id) => (await call('session::messages', { session_id: id })).messages
const results = async (id) => (await entries(id)).filter((e) => e.message?.role === 'function_result').map((e) => `${e.message.is_error ? 'error' : 'ok'}: ${short(e.message.content?.map((c) => c.text).join(' '), 120)}`)
const asks = (id) => readFileSync(`${folder}/model.log`, 'utf8').split('\n').filter((l) => l.includes(`"tag":"${id}"`) && l.includes('"results"')).length
// The cards of a chat as a console reads them, each with the key of the call it stands for.
const cardsOf = async (id) => (await call('approval::list-pending', { session_id: id })).pending.map((c) => ({ ...c, key: JSON.stringify(c.arguments_excerpt).match(/"mark":"([^"]+)"/)?.[1] }))
// Everything about a chat at one moment.
const look = async (id, keys, after, answer) => {
  const [s, cards, got] = await Promise.all([status(id).catch(() => ({ status: 'no answer' })), cardsOf(id), results(id)])
  const seen = { turn: s.status, cards: cards.length, runs: keys.map(count), asked_model: asks(id), results: got }
  keep({ id, after, answer, ...seen })
  return { ...seen, all: cards }
}
const outcome = async (p) => { try { return short(await p) } catch (e) { return `REFUSED ${short(e.message ?? e)}` } }
const refused = (answer) => answer.startsWith('REFUSED')
const decide = (id, card, decision) => {
  if (decision === 'allow') yeses.set(card.key, (yeses.get(card.key) ?? 0) + 1)
  return outcome(call('approval::resolve', { session_id: id, function_call_id: card.function_call_id, decision, ...(decision === 'deny' ? { reason: 'not today' } : {}) }, 90_000))
}
let model
const send = (id, text, idempotency_key = id) => call('harness::send', { session_id: id, model: model.id, provider: model.provider, idempotency_key, message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }, options: { functions: { allow: ['*'] } } })
const chat = async (name, calls, think_ms = 0) => {
  const id = `${name}-${stamp}`, keys = calls.map((c, i) => `${id}/call${i + 1}`)
  await send(id, `held-try ${JSON.stringify({ tag: id, think_ms, calls: calls.map((c, i) => ({ function: c.function ?? 'held-try::write', payload: { mark: keys[i], ms: c.ms ?? 0 } })) })}`)
  return { id, keys }
}
const held = async (id, n) => {
  if (!await until(async () => (await cardsOf(id)).length === n && (await status(id)).status === 'awaiting_functions', 60_000)) throw new Error(`${where(id)} never waited for a person`)
  return cardsOf(id)
}
const waits = (seen, n = 1) => seen.turn === 'awaiting_functions' && seen.cards === n && seen.runs.every((r) => r === 0)
const done = (seen, ...expected) => seen.turn === 'completed' && seen.cards === 0 && seen.runs.join() === expected.join()
const hangs = (seen) => seen.turn === 'awaiting_functions' && seen.runs[0] === 1 && seen.results.length === 0

// The programs of this stack: compose knows their numbers, the engine whether they are connected.
const containers = async () => (await call('compose::status')).containers
const pidOf = async (name) => { const c = (await containers()).find((c) => c.container === name); return c?.state === 'ready' ? c.pid : undefined }
const connected = async (name) => { const all = await call('engine::workers::list'); return (Array.isArray(all) ? all : all.workers).some((w) => w.name === name && w.status !== 'disconnected') }
const compose = async (op, container) => { const said = await outcome(call(`compose::${op}`, { container }, 180_000)); if (refused(said)) throw new Error(`compose::${op} ${container}: ${said}`) }
const ANSWERS = { harness: 'harness::chat-settings::get', 'approval-gate': 'approval::list-pending', 'llm-router': 'router::models::list' }
const back = async (name, old) => { if (!await until(async () => { const p = await pidOf(name); return p && p !== old && await connected(name) && await call(ANSWERS[name]).then(() => true) }, 90_000)) throw new Error(`${name} did not come back`) }
const restart = async (...names) => {
  const old = await Promise.all(names.map(pidOf)), t = Date.now()
  await Promise.all(names.map((n) => compose('restart', n)))
  for (const [i, n] of names.entries()) await back(n, old[i])
  return `${names.join(' and ')} back after ${Date.now() - t} ms`
}
const down = async () => { await compose('down', 'harness'); if (!await until(async () => !(await pidOf('harness')) && !(await connected('harness')), 30_000)) throw new Error('the harness is still there') }
const up = async () => { await compose('up', 'harness'); await back('harness') }
const kill = async () => {
  const pid = await pidOf('harness')
  const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim()
  if (!Number.isInteger(pid) || !/harness/.test(command)) throw new Error(`not the harness of this stack: ${pid} ${command}`)
  // A program given by its path starts through a shell: its children with it.
  const all = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number))
  const tree = [pid]
  for (const p of tree) tree.push(...all.filter(([, parent]) => parent === p).map(([child]) => child))
  for (const p of tree) process.kill(p, 'SIGKILL')
  return pid
}

const CASES = {
  async 1() { // restart while held, then yes
    const { id, keys } = await chat('1', [{}]); await held(id, 1)
    const did = await restart('harness'); await wait(30_000)
    check(id, 'after a restart it still waits, with its card, and nothing ran', waits(await look(id, keys, `${did}, 30 s later`)))
    const yes = await decide(id, (await cardsOf(id))[0], 'allow'); await ended(id); await wait(3_000)
    check(id, 'a yes runs it once and the turn finishes', done(await look(id, keys, 'yes', yes), 1))
  },
  async 2() { // restart while held, then no
    const { id, keys } = await chat('2', [{}]); await held(id, 1)
    const did = await restart('harness'); await wait(30_000)
    check(id, 'after a restart it still waits, with its card, and nothing ran', waits(await look(id, keys, `${did}, 30 s later`)))
    const no = await decide(id, (await cardsOf(id))[0], 'deny'); await ended(id); await wait(3_000)
    const seen = await look(id, keys, 'no', no)
    check(id, 'a no never runs it and the turn goes on with the refusal', done(seen, 0) && seen.results.length === 1 && seen.results[0].startsWith('error: not today'))
  },
  async 3() { // the yes comes while the harness is down, while it stops, while it starts
    for (const when of ['down', 'stopping', 'starting']) for (let i = 0; i < 3; i++) {
      const { id, keys } = await chat(`3-${when}-${i + 1}`, [{}]); const [card] = await held(id, 1)
      let yes
      if (when === 'stopping') { const going = down(); await wait([0, 40, 150][i]); yes = await decide(id, card, 'allow'); await going } else await down()
      if (when === 'down') yes = await decide(id, card, 'allow')
      const starting = up()
      if (when === 'starting') { await wait([100, 600, 1_500][i]); yes = await decide(id, card, 'allow') }
      await starting; await wait(10_000)
      const first = await look(id, keys, `yes with the harness ${when}`, yes)
      if (refused(yes) && first.runs[0] === 1) { // the harness went away while the function ran, as in case 5
        if (!known.has('hang')) await ended(id, 60_000)
        const seen = await look(id, keys, 'cut while it ran')
        judge('hang', id, { good: done(seen, 1), faulty: hangs(seen) }, 'it ran once and the turn finishes by itself', 'it ran once, its turn waits forever'); continue
      }
      if (!refused(yes)) { check(id, 'the yes was taken: it ran once and the turn finished', done(first, 1)); continue }
      check(id, 'the yes was refused: nothing ran and the card is still there', waits(first))
      const again = await decide(id, first.all[0] ?? card, 'allow'); await ended(id, 30_000); await wait(3_000)
      check(id, 'a second yes runs it once and the turn finishes', done(await look(id, keys, 'a second yes', again), 1))
    }
  },
  async 4() { // the no comes while the harness is down
    const { id, keys } = await chat('4', [{}]); const [card] = await held(id, 1)
    await down()
    const no = await decide(id, card, 'deny')
    await up(); await wait(10_000)
    const first = await look(id, keys, 'no with the harness down', no)
    check(id, 'the no was refused: nothing ran and the card is still there', refused(no) && waits(first))
    const again = await decide(id, first.all[0] ?? card, 'deny'); await ended(id, 30_000); await wait(3_000)
    check(id, 'a second no never runs it and the turn goes on', done(await look(id, keys, 'a second no', again), 0))
  },
  async 5() { // killed hard while the allowed function runs
    for (let i = 1; i <= 3; i++) {
      const { id, keys } = await chat(`5-${i}`, [{ ms: 5_000 }]); const [card] = await held(id, 1)
      const answer = decide(id, card, 'allow')
      if (!await until(() => count(keys[0]) === 1, 20_000, 20)) throw new Error('the allowed function never started')
      await wait(1_000)
      const pid = await kill(), yes = await answer
      if (!await until(async () => { const p = await pidOf('harness'); return p && p !== pid }, 10_000)) await compose('restart', 'harness')
      await back('harness', pid)
      // The third time a person says yes to the card once more, as soon as the harness is back.
      const early = i === 3 ? (await cardsOf(id))[0] : undefined
      if (early) keep({ id, after: 'a second yes at once', answer: await decide(id, early, 'allow') })
      // The harness looks for forgotten turns after 120 s: one try waits longer than that.
      const patience = known.has('hang') && i > 1 ? 30_000 : 150_000, t = Date.now()
      await ended(id, patience); await wait(3_000)
      const seen = await look(id, keys, `killed 1 s into the function, ${Math.round((Date.now() - t) / 1000)} s after its return`, yes)
      judge('hang', id, { good: done(seen, 1) && seen.results.length === 1 && seen.results[0].startsWith('error: interrupted'), faulty: hangs(seen) }, 'it ran once, the call reads as interrupted and the turn finishes by itself', 'it ran once, its turn waits forever')
      if (seen.cards) { const again = await decide(id, seen.all[0], 'allow'); await wait(8_000); check(id, 'a yes to the card that was left does not run it again', (await look(id, keys, 'a second yes', again)).runs[0] === 1) }
      if (!ENDED.includes((await status(id)).status)) {
        const stopped = await outcome(call('harness::stop', { session_id: id })); await ended(id, 15_000)
        check(id, 'Stop ends the turn', (await look(id, keys, 'Stop', stopped)).turn === 'cancelled')
      }
      const before = asks(id), sent = await outcome(send(id, `held-try ${JSON.stringify({ tag: id })}`, `${id}-next`))
      await until(() => asks(id) > before, 20_000); await ended(id, 20_000)
      const next = await look(id, keys, 'a new message', sent)
      check(id, 'the chat takes a new message, and the call still ran once', next.turn === 'completed' && asks(id) > before && next.runs[0] === 1)
    }
  },
  async 6() { // two restarts in a row; two calls in one step
    const { id, keys } = await chat('6-twice', [{}]); await held(id, 1)
    const did = [await restart('harness'), await restart('harness')]; await wait(5_000)
    check(id, 'after two restarts it still waits, with its card', waits(await look(id, keys, did.join(', then '))))
    const yes = await decide(id, (await cardsOf(id))[0], 'allow'); await ended(id); await wait(3_000)
    check(id, 'a yes runs it once and the turn finishes', done(await look(id, keys, 'yes', yes), 1))
    const two = await chat('6-two', [{}, {}]); await held(two.id, 2)
    const again = await restart('harness'); await wait(5_000)
    const both = await look(two.id, two.keys, again)
    check(two.id, 'both calls still wait, each with its card', waits(both, 2))
    const a = await decide(two.id, both.all.find((c) => c.key === two.keys[0]), 'allow'); await wait(3_000)
    const half = await look(two.id, two.keys, 'yes to the first', a)
    check(two.id, 'the first ran once, the turn waits for the second', half.turn === 'awaiting_functions' && half.cards === 1 && half.runs.join() === '1,0')
    const b = await decide(two.id, both.all.find((c) => c.key === two.keys[1]), 'deny'); await ended(two.id); await wait(3_000)
    check(two.id, 'the second never ran and the turn finishes', done(await look(two.id, two.keys, 'no to the second', b), 1, 0))
  },
  async 7() { // approval-gate and harness restart together while held, and both come back
    const { id, keys } = await chat('7', [{}]); await held(id, 1)
    const did = await restart('approval-gate', 'harness'); await wait(10_000)
    check(id, 'both came back: it still waits, with its card', waits(await look(id, keys, `${did}, 10 s later`)))
    const yes = await decide(id, (await cardsOf(id))[0], 'allow'); await ended(id); await wait(3_000)
    check(id, 'a yes runs it once and the turn finishes', done(await look(id, keys, 'yes', yes), 1))
  },
  // llm-router and harness restart while the model answers: the step runs again, and the call it then makes is held.
  async C() {
    for (let i = 1; i <= 3; i++) {
      const { id, keys } = await chat(`C-${i}`, [{}], 15_000)
      if (!await until(() => asks(id) === 1, 30_000)) throw new Error('the model was never asked')
      await wait(1_000)
      const did = await restart('llm-router', 'harness')
      await until(async () => ENDED.includes((await status(id)).status) || (await cardsOf(id)).length, 60_000)
      await wait(16_000) // past the end of the answer that was cut
      const seen = await look(id, keys, `${did} while the model answered`)
      check(id, 'the turn went on and its call waits for a person', waits(seen) && seen.asked_model === 2)
      if (!seen.cards) continue
      const yes = await decide(id, seen.all[0], 'allow'); await ended(id); await wait(2_000)
      check(id, 'a yes runs it once and the turn finishes', done(await look(id, keys, 'yes', yes), 1))
    }
  },
  async D() { // one call held, a slow check in front of the second, the harness restarts there
    for (let i = 1; i <= 2; i++) {
      const reached = new Promise((r) => { inCheck = () => r(true) })
      const { id, keys } = await chat(`D-${i}`, [{}, { function: 'held-try::second' }])
      if (!await Promise.race([reached, wait(30_000)])) throw new Error('the slow check was never asked')
      if (!await until(async () => (await cardsOf(id)).length === 1, 10_000)) throw new Error('the first call was not held')
      const did = await restart('harness'); await wait(25_000)
      const seen = await look(id, keys, `${did}, 25 s later`), of = keys.map((key) => seen.all.filter((c) => c.key === key))
      judge('twice', id, { good: waits(seen, 2) && of.every((c) => c.length === 1), faulty: waits(seen, 3) && of[0].length === 2 }, 'each call waits with one card', 'the first call has two cards')
      const chosen = of.map((c) => c.at(-1)).filter(Boolean)
      for (const card of chosen) await decide(id, card, 'allow')
      for (const card of seen.all.filter((c) => !chosen.includes(c))) await decide(id, card, 'deny')
      await ended(id, 30_000); await wait(3_000)
      check(id, 'one yes for each call runs each once and the turn finishes', done(await look(id, keys, 'a yes for each call, a no to the rest'), 1, 1))
    }
  },
}
for (const name of wanted ?? []) if (!CASES[name]) throw new Error(`no case ${name}`)
model = await until(async () => (await call('router::models::list')).models.find((m) => m.id === 'gpt-6-luna'), 60_000)
if (!model) throw new Error('no made-up model')
line(`programs: ${(await containers()).map((c) => `${c.container} ${c.version ?? 'as given'}`).join(', ')}`)
await wait(3_000)
for (const [name, run] of Object.entries(CASES)) {
  if (wanted && !wanted.has(name)) continue
  try { await run() } catch (e) { keep({ case: name, broke: String(e.stack) }); mark('bad', `${name}-broke off-${stamp}`, 'the case broke off'); await up().catch(() => {}) }
  tell()
}
for (const key of new Set(runs.map((r) => r.key))) if (count(key) > 1) mark('bad', key.split('/')[0], 'the function ran once too often')
const ends = [...verdicts.values()], bad = ends.filter((v) => v === 'bad' || v === 'gone').length
line(`${ends.length} tries: ${ends.length - bad} as expected (${ends.filter((v) => v === 'known').length} of them known faults), ${bad} not`)
process.exit(bad ? 1 : 0)
