// iii's session-manager, its nightly clean-up, tried with a real engine and made-up chats.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Chat, chats, compacted, DAY, expected, firstChats, HOUR, MIN, outputBytes, plain, result } from './data.mjs'
import { compare, names, replay, snapshot, total } from './files.mjs'
import {
  call, clockBack, connect, DATA, disconnect, LOGS, logOf, mostMemory, playModel, ROOT, served, setClock, sleep, start, stop, stopAll,
  until, watchMemory,
} from './stack.mjs'

const SETTING = 'session-manager-cleanup'
const BEFORE = path.join(ROOT, 'before')
// Every night of the try is in the past, seven of them, so that no time in it is later than today.
const T0 = Math.floor(Date.now() / DAY) * DAY - 8 * DAY + 3 * HOUR
const night = (n) => T0 + (n - 1) * DAY

let failures = 0
const table = []
const check = (what, ok, seen = '') => {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${seen === '' ? '' : `  [${typeof seen === 'string' ? seen : JSON.stringify(seen)}]`}`)
  return ok
}
const title = (words) => console.log(`\n==== ${words}`)
const report = async () => {
  const from = performance.now()
  const value = await call('session::tool-output::report', {}, 300_000)
  value.took_s = Number(((performance.now() - from) / 1000).toFixed(1))
  return value
}
const show = (name, value) => console.log(`-- ${name}\n${JSON.stringify(value, null, 1)}`)
const set = (on) => call('configuration::set', { id: SETTING, value: { delete_old_tool_output: on } })
const passLines = () => logOf('session-manager').filter((line) => line.includes('deleted old tool output'))
const keep = () => {
  fs.rmSync(BEFORE, { recursive: true, force: true })
  execFileSync('cp', ['-a', '--reflink=auto', DATA, BEFORE])
  return snapshot(DATA)
}

// A second observer of the same time, to know that the tick came. The expression is written in another way, so it is
// a job of its own in the cron worker. That worker sleeps on a clock `date` does not move: each night needs a new job.
const ticks = []
let probe
let iii
async function probeNight() {
  await probe?.dispose()
  probe = iii.observe({ function_id: 'cron::on-tick', args: { expression: '0 0 3 * * * *' }, capture: ['output'] }, 'try::tick')
  await probe.ready()
}
const tickOf = (n) => until(`the tick of night ${n}`, () => ticks.find((tick) => Date.parse(tick.scheduled_time) === night(n)), 200_000, 50)

/** What the report should count now, and what a pass should cut. */
function due(at) {
  const cut = new Map()
  const reported = { results: 0, bytes: 0, by: {} }
  for (const [key, one] of expected) {
    if (one.done || one.cutAt >= at) continue
    const chat = chats.get(key.split('/')[0])
    if (!chat.block) cut.set(key, one)
    if (!chat.block || chat.reported) {
      reported.results += 1
      reported.bytes += one.bytes
      reported.by[one.fn] = (reported.by[one.fn] ?? 0) + 1
    }
  }
  return { cut, reported }
}

function checkReport(words, value) {
  const { reported } = due(Date.now())
  const by = Object.fromEntries(Object.entries(value.by_function).map(([fn, amount]) => [fn, amount.results]))
  check(`${words}: the report counts what should go`, value.output.results === reported.results && value.output.bytes === reported.bytes, {
    results: value.output.results, bytes: value.output.bytes, expected: [reported.results, reported.bytes],
  })
  check(`${words}: by function too`, JSON.stringify(Object.entries(by).sort()) === JSON.stringify(Object.entries(reported.by).sort()), by)
}

/** Every file against what was there before: only `cut` may be cut, and nothing else may differ. */
function judge(words, before, cut, { appended = {}, partly = false } = {}) {
  const after = snapshot(DATA)
  const seen = new Set()
  const wrong = []
  const perChat = new Map()
  let changed = 0
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    if (!before.has(name) || !after.has(name)) {
      wrong.push(`${name} ${before.has(name) ? 'is gone' : 'is new'}`)
      continue
    }
    if (before.get(name).mode !== after.get(name).mode) wrong.push(`${name}: the file mode changed`)
    if (before.get(name).hash === after.get(name).hash) continue
    changed += 1
    const id = name.replace(/\.jsonl$/, '')
    const found = compare(replay(path.join(BEFORE, name)), replay(path.join(DATA, name)))
    wrong.push(...found.wrong.map((why) => `${id}: ${why}`))
    if (appended[id]) {
      if (JSON.stringify(found.added) !== JSON.stringify([appended[id]])) wrong.push(`${id}: added ${JSON.stringify(found.added)}`)
      if (found.leaf !== appended[id]) wrong.push(`${id}: the leaf is ${found.leaf}`)
    } else {
      if (found.added.length) wrong.push(`${id}: new entries ${found.added}`)
      if (found.meta) wrong.push(`${id}: the meta changed ${JSON.stringify(found.meta)}`)
      if (found.leaf) wrong.push(`${id}: the leaf changed`)
    }
    for (const [entry, how] of found.cut) {
      const key = `${id}/${entry}`
      seen.add(key)
      perChat.set(id, (perChat.get(id) ?? 0) + 1)
      const one = expected.get(key)
      if (one) one.done = true
      if (how.removed.at < Date.now() - DAY || how.removed.at > Date.now()) wrong.push(`${key}: at ${how.removed.at}`)
    }
  }
  const extra = [...seen].filter((key) => !cut.has(key))
  const missing = [...cut.keys()].filter((key) => !seen.has(key))
  check(`${words}: nothing was cut that should stay`, extra.length === 0, extra.slice(0, 10))
  if (!partly) check(`${words}: all that should go went`, missing.length === 0, `${seen.size} of ${cut.size}${missing.length ? ` missing ${missing.slice(0, 10)}` : ''}`)
  check(`${words}: every other entry, every meta and every other file is the same`, wrong.length === 0, wrong.slice(0, 10))
  const due_ = new Map()
  for (const key of cut.keys()) due_.set(key.split('/')[0], (due_.get(key.split('/')[0]) ?? 0) + 1)
  for (const [id, chat] of chats) {
    const was = due_.get(id) ?? 0
    const is = perChat.get(id) ?? 0
    const same = before.get(`${id}.jsonl`)?.hash === after.get(`${id}.jsonl`)?.hash
    table.push({ words, id, what: chat.what, why: chat.block ?? '', due: was, cut: is, same })
  }
  return { after, changed, seen, missing }
}

const stamp = (line) => Date.parse(line.trim().split(/\s+/)[0])
/** Waits for the line a pass ends with. */
async function passEnds(count, ms = 600_000) {
  const line = await until('the end of the pass', () => passLines()[count], ms, 100)
  console.log(`   log: ${line.trim()}`)
  return line
}

/** One night with the setting on: the clock goes to shortly before it, cron starts anew, the pass runs. */
async function nightOn(n, { restart = ['cron'], during, partly, appended } = {}) {
  const words = `night ${n}`
  setClock(night(n) - 100_000)
  for (const name of restart) await stop(name)
  for (const name of restart) start(name)
  await served('session::tool-output::report')
  await served('cron::on-tick')
  await sleep(1500)
  await probeNight()
  const before = keep()
  const { cut } = due(night(n) + 30_000)
  const passes = passLines().length
  check(`${words}: the files were read in time before it`, Date.now() < night(n) - 5000, new Date().toISOString())
  watchMemory('session-manager')
  const meanwhile = during?.()
  await tickOf(n)
  const line = await passEnds(passes)
  await meanwhile
  const peak = mostMemory('session-manager')
  const judged = judge(words, before, cut, { partly, appended })
  const last = await report()
  const took = (stamp(line) - last.last_deletion.at) / 1000
  show(`${words}: last_deletion`, last.last_deletion)
  console.log(`   the pass took ${took.toFixed(1)} s, at most ${peak} of memory; the files take ${total(before)} -> ${total(judged.after)} bytes`)
  check(`${words}: the report says what was done`, last.last_deletion.results === judged.seen.size, last.last_deletion)
  check(`${words}: nothing lies beside the chats`, names(DATA).every((name) => name.endsWith('.jsonl')), names(DATA).filter((name) => !name.endsWith('.jsonl')))
  check(`${words}: one pass only`, passLines().length === passes + 1, passLines().length - passes)
  return { ...judged, last, line }
}

const steps = []
const step = (words, run) => steps.push([words, run])

step('Chats made by the worker itself, 41 days before the first night', async () => {
  setClock(T0 - 41 * DAY)
  start('engine')
  await sleep(1500)
  iii = connect()
  start('session-manager')
  await served('session::tool-output::report')
  const make = async (id, what) => {
    await call('session::ensure', { session_id: id, title: what })
    chats.set(id, { what, block: null, reported: true })
  }
  const turn = async (id, t, goes) => {
    const say = (entry_id, message, origin) => call('session::append', { session_id: id, entry_id, message, ...(origin && { origin }) })
    const user = { role: 'user', content: [{ type: 'text', text: 'please go on' }], timestamp: Date.now() }
    await say(`e_idem_real-${t}`, user)
    const message = { ...result('shell::exec', 50_000), timestamp: Date.now() }
    await say(`r${t}`, message, { turn_id: `t${t}` })
    if (goes) expected.set(`${id}/r${t}`, { cutAt: Date.now() + 30 * DAY + MIN, bytes: outputBytes(message), fn: 'shell::exec' })
    const answer = { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end', model: 'made-up-model', provider: 'made-up', timestamp: Date.now() }
    return (await say(`a${t}`, answer, { turn_id: `t${t}` })).entry_id
  }
  await make('s_try_real', 'an old chat the worker wrote itself')
  let leaf
  for (let t = 1; t <= 4; t++) leaf = await turn('s_try_real', t, t <= 2)
  // A fork with three turns of its own: the copies and the first of them may go.
  const { session_id: fork } = await call('session::fork', { session_id: 's_try_real', entry_id: leaf })
  chats.set(fork, { what: 'an old fork with turns of its own', block: null, reported: true })
  const { entries } = replay(path.join(DATA, `${fork}.jsonl`))
  for (const [id, entry] of entries)
    if (entry.message?.role === 'function_result')
      expected.set(`${fork}/${id}`, { cutAt: Date.now() + 30 * DAY + MIN, bytes: outputBytes(entry.message), fn: 'shell::exec' })
  for (let t = 5; t <= 7; t++) await turn(fork, t, t === 5)
  const { session_id: bare } = await call('session::fork', { session_id: 's_try_real', entry_id: leaf })
  chats.set(bare, { what: 'an old fork nobody wrote in', block: null, reported: true })
  check('two forks were made', fork !== bare)
  await disconnect()
  await stopAll()
})

step('The chats and the workers', async () => {
  firstChats(DATA, T0)
  const files = snapshot(DATA)
  console.log(`   ${files.size} chats, ${total(files)} bytes`)
  check('the chats take more than 1 GiB', total(files) > 2 ** 30)
  setClock(night(1) - 5 * MIN)
  start('engine')
  await sleep(1500)
  iii = connect()
  iii.registerFunction('try::tick', async ({ output }) => {
    ticks.push(output)
    console.log(`   tick: ${JSON.stringify(output)}`)
    return {}
  })
  const seen = playModel()
  for (const name of ['queue', 'state', 'iii-directory', 'session-manager', 'context-manager', 'cron', 'approval-gate', 'harness']) start(name)
  for (const id of ['session::tool-output::report', 'cron::on-tick', 'approval::list-pending', 'harness::ask::list']) await served(id)
  await until('the harness', () => logOf('harness').some((line) => line.includes('harness ready')), 60_000)
  await sleep(3000)
  globalThis.model = seen
  const { value } = await call('configuration::get', { id: SETTING })
  check('the setting is there, and off', value.delete_old_tool_output === false, value)
  show('the lists as the pass asks for them', {
    asks: await call('harness::ask::list', { limit: 200 }),
    holds: await call('approval::list-pending', { limit: 500 }),
  })
})

step('Night 1, the setting is off', async () => {
  const before = keep()
  setClock(night(1) - 20_000)
  await probeNight()
  await tickOf(1)
  await sleep(10_000)
  judge('night 1 (off)', before, new Map())
  check('night 1 (off): no pass ran', passLines().length === 0)
  const answer = await call('session::tool-output::on-night', {})
  check('called by name, the job does not start', answer.started === false, answer)
  const value = await report()
  show('the report', value)
  checkReport('after night 1', value)
  check('the report says that it is off, and that no pass ran', value.deletion_on === false && value.last_deletion === undefined)
  judge('after the report', before, new Map())
})

step('Question cards and approvals, by real turns', async () => {
  setClock(night(2) - 20 * MIN)
  // Not yet two days after their compaction, or their last use, on nights 2 and 3.
  compacted(DATA, 's_try_compacted_fresh', 'compacted 20 hours before the second night', { updatedAt: night(2) - HOUR, compactedAt: night(2) - 20 * HOUR })
  plain(DATA, 's_try_sub_recent', 'a sub-agent used 20 hours before the second night', {
    bytes: 0, turns: 2, size: 20_000, keepNone: true, updatedAt: night(2) - 20 * HOUR, meta: { metadata: { parent_session_id: 's_try_parent_quiet' } },
  })
  const send = (session_id, message) =>
    call('harness::send', {
      session_id, message, model: 'made-up-model', provider: 'made-up', idempotency_key: `try-${session_id}`,
      options: { functions: { allow: ['harness::ask', 'try::publish'], deny: [], expose: 'native' } },
    })
  const asks = ['s_try_ask_open', 's_try_ask_quiet', 's_try_ask_dismissed']
  const holds = ['s_try_hold_open', 's_try_hold_quiet']
  for (const id of asks) await send(id, 'PLEASE ASK me which colour.')
  for (const id of holds) await send(id, 'PLEASE PUBLISH it.')
  const open = () => call('harness::ask::list', { state: 'open', limit: 200 })
  await until('three open questions', async () => (await open()).entries.length === 3)
  await until('two held calls', async () => (await call('approval::list-pending', { limit: 500 })).pending.length === 2)
  await until('the status of the asking chats', async () => {
    const metas = await Promise.all(asks.map((session_id) => call('session::get', { session_id })))
    return metas.every(({ meta }) => meta.status_reason === 'awaiting answer')
  })
  await sleep(2000)
  await call('harness::ask::dismiss', { session_id: 's_try_ask_dismissed', question_id: 'ask-s_try_ask_dismissed', by: { channel: 'chat' } })
  // What the pass must not trust: a status that does not show that somebody is asked.
  await call('session::set-status', { session_id: 's_try_ask_quiet', status: 'done' })
  await call('session::set-status', { session_id: 's_try_hold_quiet', status: 'done' })
  await sleep(2000)
  const block = (id, why, reported) => Object.assign(chats.get(id), { block: why, reported })
  block('s_try_ask_open', 'asks', false)
  block('s_try_hold_open', 'holds a call', false)
  block('s_try_ask_quiet', 'asks, says the harness', true)
  block('s_try_hold_quiet', 'holds a call, says the gate', true)
  block('s_try_sub_of_ask_quiet', 'the chat above asks', true)
  block('s_try_sub_of_hold_quiet', 'the chat above holds a call', true)
  const states = {}
  for (const session_id of [...asks, ...holds, 's_try_parent_working']) {
    const { meta } = await call('session::get', { session_id })
    states[session_id] = [meta.status, meta.status_reason ?? null]
  }
  show('their states', states)
  show('what waits', {
    asks: (await call('harness::ask::list', { limit: 200 })).entries.map((ask) => [ask.session_id, ask.question_id, ask.state]),
    holds: (await call('approval::list-pending', { limit: 500 })).pending.map((hold) => [hold.session_id, hold.function_call_id]),
  })
  check('the chat that works still says so', states.s_try_parent_working[0] === 'working')
  check('the held chat works, the asking chat awaits an answer', states.s_try_hold_open[0] === 'working' && states.s_try_ask_open[1] === 'awaiting answer')
  check('the hidden ones say nothing', states.s_try_ask_quiet[1] === null && states.s_try_hold_quiet[0] === 'done')
})

let night2
step('Night 2, the setting is switched on', async () => {
  setClock(night(2) - 150_000)
  const before = keep()
  await set(true)
  await until('the observer', () => logOf('session-manager').some((line) => line.includes('old tool output is deleted each night')))
  const value = await report()
  show('the report before the pass', value)
  check('the report says that it is on', value.deletion_on === true)
  checkReport('before night 2', value)
  const answer = await call('session::tool-output::on-night', { output: { scheduled_time: new Date(night(2)).toISOString() } })
  check('called by name while it is on, the job does not start', answer.started === false, answer)
  const forged = iii.observe({ function_id: 'cron::on-tick', args: { expression: '*/1 * * * * *' }, capture: ['output'] }, 'session::tool-output::on-night')
  const observes = await forged.ready().then(() => 'accepted', (error) => `refused: ${error.message}`)
  await sleep(4000)
  await forged.dispose()
  check("another worker's observer of the clock does not start it", passLines().length === 0, observes)
  await probeNight()
  check('there is time left before the night', Date.now() < night(2) - 5000, new Date().toISOString())
  const { cut } = due(night(2) + 30_000)
  watchMemory('session-manager')
  await tickOf(2)
  const line = await passEnds(0)
  const peak = mostMemory('session-manager')
  night2 = judge('night 2', before, cut)
  const last = await report()
  show('the report after the pass', last)
  const took = (stamp(line) - last.last_deletion.at) / 1000
  console.log(`   the pass took ${took.toFixed(1)} s, at most ${peak} of memory`)
  console.log(`   the files take ${total(before)} bytes before and ${total(night2.after)} after; ${night2.changed} files changed`)
  const bytes = [...cut.values()].reduce((sum, one) => sum + one.bytes, 0)
  const pass = last.last_deletion
  check('night 2: the pass counts what was cut', pass.results === cut.size && pass.bytes === bytes && pass.stopped === undefined && pass.chats === night2.changed, pass)
  checkReport('after night 2', last)
  check('night 2: nothing lies beside the chats', names(DATA).every((name) => name.endsWith('.jsonl')))

  // How a cut chat reads.
  const mixed = await call('session::messages', { session_id: 's_try_mixed', limit: 100 })
  const results = new Map(mixed.messages.filter((m) => m.message?.role === 'function_result').map((m) => [m.entry_id, m.message]))
  console.log('-- s_try_mixed through session::messages')
  for (const [kind, id] of Object.entries(chats.get('s_try_mixed').kinds)) {
    const { content, details } = results.get(id)
    const words = content[0].text
    console.log(`   ${kind.padEnd(28)} ${details?.output_removed ? `${words} ${JSON.stringify(details)}` : `stays, ${words.length} characters`}`)
  }
  const real = await call('session::messages', { session_id: 's_try_real', limit: 100 })
  const read = real.messages.map((m) => [m.entry_id, Boolean(m.message.details?.output_removed)])
  check(
    'a cut chat reads whole through session::messages: 12 messages, of which r1 and r2 are notes',
    read.length === 12 && read.filter(([, cut]) => cut).map(([id]) => id).join() === 'r1,r2',
    read.map(([id, cut]) => (cut ? `${id} (cut)` : id)).join(' '),
  )
})

step('Night 3, still on', async () => {
  const { changed } = await nightOn(3)
  check('night 3: no file changed', changed === 0, changed)
})

step('Night 4, switched off again, with a new old chat', async () => {
  await set(false)
  await until('the observer to go', () => logOf('session-manager').some((line) => line.includes('old tool output is no longer deleted')))
  plain(DATA, 's_try_new_old', 'an old chat that came while it was off', { updatedAt: night(4) - 45 * DAY, bytes: 5_000_000 })
  setClock(night(4) - 110_000)
  const before = keep()
  const passes = passLines().length
  const value = await report()
  checkReport('before night 4', value)
  await probeNight()
  await tickOf(4)
  await sleep(10_000)
  const { changed } = judge('night 4 (off)', before, new Map())
  check('night 4 (off): no pass ran, no file changed', passLines().length === passes && changed === 0)
})

step('Night 5, on again: nobody waits any more, and somebody writes to a chat while it is copied', async () => {
  setClock(night(5) - 5 * MIN)
  for (const id of ['s_try_ask_open', 's_try_ask_quiet'])
    await call('harness::ask::dismiss', { session_id: id, question_id: `ask-${id}`, by: { channel: 'chat' } })
  for (const id of ['s_try_hold_open', 's_try_hold_quiet'])
    await call('approval::resolve', { session_id: id, function_call_id: `publish-${id}`, decision: 'deny', reason: 'not now' })
  await until('the held turns to end', async () => {
    const metas = await Promise.all(['s_try_hold_open', 's_try_hold_quiet'].map((session_id) => call('session::get', { session_id })))
    return metas.every(({ meta }) => meta.status === 'done') && (await call('approval::list-pending', {})).pending.length === 0
  })
  await sleep(3000)
  for (const id of ['s_try_ask_open', 's_try_ask_quiet', 's_try_hold_open', 's_try_hold_quiet', 's_try_sub_of_ask_quiet', 's_try_sub_of_hold_quiet'])
    Object.assign(chats.get(id), { block: null, reported: true })
  const copied = path.join(DATA, 's_try_next_big.jsonl.cut')
  // Somebody writes to it, so nothing of it goes this night, and it is no longer idle.
  Object.assign(chats.get('s_try_next_big'), { block: 'somebody wrote to it meanwhile', reported: false })
  setClock(night(5) - 130_000)
  await set(true)
  await nightOn(5, {
    appended: { s_try_next_big: 'e_idem_meanwhile' },
    during: async () => {
      await until('the copy of the large chat', () => fs.existsSync(copied), 300_000, 1)
      const from = performance.now()
      await call('session::append', {
        session_id: 's_try_next_big', entry_id: 'e_idem_meanwhile',
        message: { role: 'user', content: [{ type: 'text', text: 'one more thing' }], timestamp: Date.now() },
      })
      console.log(`   a message was written in ${(performance.now() - from).toFixed(0)} ms; the copy is ${fs.existsSync(copied) ? 'still there' : 'gone'}`)
    },
  })
})

step('Night 6, the harness is killed in the middle of the pass', async () => {
  const { seen, missing, last } = await nightOn(6, {
    partly: true,
    during: async () => {
      const copies = new Set()
      await until('the third copy', () => {
        for (const name of fs.readdirSync(DATA)) if (name.endsWith('.cut')) copies.add(name)
        return copies.size >= 3
      }, 300_000, 1)
      console.log(`   the harness is killed at ${new Date().toISOString()}, after ${[...copies]}`)
      await stop('harness', 'SIGKILL')
    },
  })
  check('night 6: the pass ended there, and says why', seen.size > 0 && missing.length > 0 && /not known which chats wait/.test(last.last_deletion.stopped ?? ''), {
    cut: seen.size, left: missing.length, stopped: last.last_deletion.stopped,
  })
})

step('Night 7, the harness and the session-manager started again', async () => {
  start('harness')
  await until('the harness', () => logOf('harness').filter((line) => line.includes('harness ready')).length === 2, 90_000)
  await sleep(3000)
  const { last } = await nightOn(7, { restart: ['cron', 'session-manager'] })
  check('night 7: the pass went through', last.last_deletion.stopped === undefined && last.last_deletion.results > 0, last.last_deletion)
  checkReport('after night 7', last)
})

fs.mkdirSync(DATA, { recursive: true })
fs.mkdirSync(LOGS, { recursive: true })
try {
  for (const [words, run] of steps) {
    title(words)
    await run()
  }
} catch (error) {
  failures += 1
  console.log(`FAIL  the try stopped here: ${error.stack}`)
  if (globalThis.model) show('the model was asked', globalThis.model)
} finally {
  await Promise.race([stopAll(), sleep(60_000)])
  clockBack()
}

title('Each chat, each night: results due, results cut, whether the file is the same')
const nights = [...new Set(table.map((row) => row.words))].filter((words) => words.startsWith('night'))
for (const [id, chat] of chats) {
  const cells = nights.map((words) => {
    const row = table.find((one) => one.words === words && one.id === id)
    return row ? `${row.due}/${row.cut}${row.same ? '=' : '*'}` : '-'
  })
  console.log(`${id.padEnd(40)} ${cells.map((cell) => cell.padEnd(10)).join('')} ${chat.what}`)
}
console.log(`nights: ${nights.join(' | ')}; due/cut, = the same file, * another file`)
title('Warnings of the session-manager')
const warnings = logOf('session-manager').filter((line) => / (WARN|ERROR) /.test(line))
console.log(warnings.slice(0, 40).join('\n') || 'none')
console.log(`\n${failures ? `${failures} FAILED` : 'ALL PASSED'}`)
process.exit(failures ? 1 : 0)
