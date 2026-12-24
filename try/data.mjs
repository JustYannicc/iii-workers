// Made-up chats in the file format of iii's session-manager, and what the nightly clean-up should do
// to each of their results. Every name, text and number in them is invented.
import fs from 'node:fs'
import path from 'node:path'

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR
const SCALE = Number(process.env.SCALE ?? 1)

// ---- text that looks like the output of a command ----
let seed = 48
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}
const WORDS =
  'apple river stone cloud green table lamp seven north paper glass wheel bread music garden window yellow boat winter summer train letter silver market bridge forest candle orange pencil'.split(
    ' ',
  )
let pool = ''
while (pool.length < 6_000_000) {
  const line = []
  for (let i = 0; i < 12; i++) line.push(WORDS[Math.floor(random() * WORDS.length)])
  pool += `${line.join(' ')} ${Math.floor(random() * 1000)}\n`
}
export const text = (bytes) => {
  const from = Math.floor(random() * (pool.length - bytes))
  return `lines: ${pool.slice(from, from + bytes)}`
}

// ---- what is expected ----
/** `${session}/${entry}` -> { cutAt, bytes, fn } of each result that may lose its output one day. */
export const expected = new Map()
/** session -> { what, block, reported }: why the pass leaves a chat alone, and whether the report still counts it. */
export const chats = new Map()

export const outputBytes = (message) =>
  Buffer.byteLength(JSON.stringify(message.content)) + Buffer.byteLength(JSON.stringify(message.details ?? null))

export function result(fn, bytes, more = {}) {
  return {
    role: 'function_result',
    function_call_id: 'call',
    function_id: fn,
    content: [{ type: 'text', text: text(bytes) }],
    details: { exit_code: 0, timed_out: false },
    is_error: false,
    timestamp: 0,
    ...more,
  }
}

/** One chat, written line by line as the worker appends them. */
export class Chat {
  constructor(dir, id, what, { updatedAt, meta = {}, block = null, reported = !block }) {
    this.id = id
    this.file = path.join(dir, `${id}.jsonl`)
    this.fd = fs.openSync(this.file, 'w')
    this.at = updatedAt - 6 * HOUR
    this.n = 0
    this.turn = 0
    this.updatedAt = updatedAt
    this.leaf = null
    this.compactedAt = null
    this.meta = {
      session_id: id,
      title: what,
      description: '',
      status: 'done',
      kind: 'user',
      created_at: this.at,
      updated_at: this.at,
      message_count: 0,
      ...meta,
    }
    this.quick = this.meta.metadata?.parent_session_id && !this.meta.forked_from
    this.pending = []
    chats.set(id, { what, block, reported })
    this.line({ type: 'meta', meta: this.meta })
  }
  line(record) {
    fs.writeSync(this.fd, `${JSON.stringify(record)}\n`)
  }
  raw(textLine) {
    fs.writeSync(this.fd, textLine)
  }
  entry(id, body, { parent, at } = {}) {
    this.at = at ?? this.at + 1000
    const entry = { id, parent_id: parent === undefined ? this.leaf : parent, timestamp: this.at, revision: 0, ...body }
    if (entry.message) {
      entry.message.timestamp = this.at
      this.meta.message_count += 1
    }
    this.meta.updated_at = this.at
    this.line({ type: 'append', entry, meta: this.meta })
    this.leaf = id
    return id
  }
  next(kind) {
    this.n += 1
    return `e_${kind}_${this.n}`
  }
  user(words = 'please go on', opts = {}) {
    this.turn += 1
    return this.entry(
      opts.id ?? `e_idem_try-${++this.n}`,
      { kind: 'message', message: { role: 'user', content: [{ type: 'text', text: words }] } },
      opts,
    )
  }
  assistant(content, stop) {
    return this.entry(this.next('a'), {
      kind: 'message',
      origin: { turn_id: `t_${this.id}_${this.turn}` },
      message: { role: 'assistant', content, stop_reason: stop, model: 'made-up-model', provider: 'made-up', timestamp: 0 },
    })
  }
  /** A call and its result. `goes` says by which rule its output may go one day: 'idle', 'compacted', or false. */
  step(message, goes) {
    const call = `call_${++this.n}`
    this.assistant([{ type: 'function_call', id: call, function_id: message.function_id, arguments: { of: call } }], 'function_call')
    message.function_call_id = call
    const id = this.entry(this.next('r'), { kind: 'message', origin: { turn_id: `t_${this.id}_${this.turn}` }, message })
    if (goes) this.pending.push({ id, goes, bytes: outputBytes(message), fn: message.function_id })
    return id
  }
  answer() {
    return this.assistant([{ type: 'text', text: 'Done, as asked.' }], 'end')
  }
  compaction(at) {
    this.compactedAt = at
    this.entry(
      this.next('c'),
      {
        kind: 'custom',
        custom_type: 'compaction',
        data: { summary: 'What was said so far, in short.', tail_start_entry_id: null, tokens_before: 7 },
      },
      { at },
    )
  }
  close({ torn } = {}) {
    this.meta.updated_at = this.updatedAt
    this.line({ type: 'meta', meta: this.meta })
    if (torn) this.raw(torn)
    fs.closeSync(this.fd)
    for (const { id, goes, bytes, fn } of this.pending) {
      const cutAt = goes === 'compacted' ? this.compactedAt + 2 * DAY : this.updatedAt + (this.quick ? 2 : 30) * DAY
      expected.set(`${this.id}/${id}`, { cutAt, bytes, fn, rule: goes })
    }
    return this
  }
}

const FNS = ['shell::exec', 'coder::read-file', 'claude-code::Bash', 'shell::fs::grep']

/** A plain chat of `turns` turns that takes about `bytes`; the last two turns are kept from the idle rule. */
export function plain(dir, id, what, { bytes, turns = 5, size = 200_000, ...opts }) {
  const chat = new Chat(dir, id, what, opts)
  const kept = opts.keepNone ? 0 : 2
  const perTurn = Math.max(1, Math.round((bytes * SCALE) / turns / size))
  for (let t = 1; t <= turns; t++) {
    chat.user()
    for (let i = 0; i < perTurn; i++) chat.step(result(FNS[i % FNS.length], size), t <= turns - kept && 'idle')
    chat.answer()
  }
  return chat.close()
}

/** Used lately, but compacted: what came before the record may go, what came after may not. */
export function compacted(dir, id, what, { compactedAt, ...opts }) {
  const chat = new Chat(dir, id, what, opts)
  chat.at = compactedAt - 8 * HOUR
  for (let t = 1; t <= 3; t++) {
    chat.user()
    for (let i = 0; i < 3; i++) chat.step(result(FNS[i], 30_000), 'compacted')
    chat.answer()
  }
  chat.compaction(compactedAt)
  for (let t = 4; t <= 6; t++) {
    chat.user()
    // The idle rule would take the first of these turns after 30 more days.
    for (let i = 0; i < 2; i++) chat.step(result(FNS[i], 30_000), t === 4 && 'idle')
    chat.answer()
  }
  return chat.close()
}

/** The chats of the first night, `t0` (epoch ms). */
export function firstChats(dir, t0) {
  const old = t0 - 45 * DAY
  const mb = 1_000_000
  for (let i = 1; i <= 8; i++) plain(dir, `s_try_old_${i}`, 'an old chat with large outputs', { updatedAt: old, bytes: 40 * mb })
  for (let i = 1; i <= 24; i++)
    plain(dir, `s_try_yesterday_${i}`, 'a chat used yesterday', { updatedAt: t0 - DAY + i * MIN, bytes: 49 * mb })
  // More than 30 days old only from the fifth night on.
  plain(dir, 's_try_next_big', 'a large chat, old from the fifth night on', { updatedAt: t0 - 26.5 * DAY, bytes: 250 * mb })
  for (let i = 1; i <= 2; i++)
    plain(dir, `s_try_next_${i}`, 'a chat that is old from the fifth night on', { updatedAt: t0 - 26.5 * DAY, bytes: 30 * mb })
  // And these from the sixth.
  for (let i = 1; i <= 8; i++)
    plain(dir, `s_try_last_${i}`, 'a chat that is old from the sixth night on', { updatedAt: t0 - 25.5 * DAY, bytes: 30 * mb })

  mixed(dir, old)
  branches(dir, old)

  plain(dir, 's_try_automation', 'an old automation, which keeps no last turns', {
    updatedAt: old, bytes: 0, turns: 2, size: 20_000, keepNone: true, meta: { kind: 'automation' },
  })
  plain(dir, 's_try_e2e', 'the chat of an end-to-end test', {
    updatedAt: old, bytes: 0, size: 20_000, meta: { kind: 'e2e' }, block: 'e2e',
  })

  // Sub-agents. Idle for 3 days on the first night.
  const small = { bytes: 0, turns: 2, size: 20_000, keepNone: true }
  const below = (parent) => ({ metadata: { parent_session_id: parent } })
  plain(dir, 's_try_parent_quiet', 'a parent that rests', { updatedAt: t0 - DAY, bytes: 0, size: 20_000 })
  plain(dir, 's_try_sub_idle', 'a sub-agent idle for 3 days', { ...small, updatedAt: t0 - 3 * DAY, meta: below('s_try_parent_quiet') })
  plain(dir, 's_try_parent_working', 'a parent that works', {
    updatedAt: t0 - 2 * HOUR, bytes: 0, size: 20_000, block: 'works',
    meta: { status: 'working', status_reason: 'running tools', metadata: { agent: 'made-up-agent' } },
  })
  plain(dir, 's_try_sub_of_working', 'a sub-agent below a chat that works', {
    ...small, updatedAt: t0 - 3 * DAY, meta: below('s_try_parent_working'), block: 'the chat above works',
  })
  plain(dir, 's_try_sub_of_sub', 'a sub-agent two below a chat that works', {
    ...small, updatedAt: t0 - 3 * DAY, meta: below('s_try_sub_of_working'), block: 'the chat above works',
  })

  compacted(dir, 's_try_compacted', 'compacted 5 days ago, used today', { updatedAt: t0 - 2 * HOUR, compactedAt: t0 - 5 * DAY })

  // The real turns of the second night go into these.
  for (const [id, what] of [
    ['s_try_ask_open', 'an open question card'],
    ['s_try_ask_quiet', 'an open question card the status does not show'],
    ['s_try_ask_dismissed', 'a question card that was dismissed'],
    ['s_try_hold_open', 'a held approval'],
    ['s_try_hold_quiet', 'a held approval the status does not show'],
  ])
    compacted(dir, id, what, { updatedAt: t0 - 2 * HOUR, compactedAt: t0 - 5 * DAY })
  plain(dir, 's_try_sub_of_ask_quiet', 'a sub-agent below the hidden question', {
    ...small, updatedAt: t0 - 3 * DAY, meta: below('s_try_ask_quiet'),
  })
  plain(dir, 's_try_sub_of_hold_quiet', 'a sub-agent below the hidden approval', {
    ...small, updatedAt: t0 - 3 * DAY, meta: below('s_try_hold_quiet'),
  })

  // Cards the harness knows nothing of.
  const card = (chat, question) =>
    chat.step(
      result('harness::ask', 10, { content: [], details: { status: 'awaiting_answer', question_id: question, questions: [] } }),
      false,
    )
  for (const [id, what, meta] of [
    ['s_try_card_in_file', 'a question card only the chat has', {}],
    ['s_try_fork_with_card', 'a fork with a copy of a question card', { forked_from: 's_try_ask_open' }],
  ]) {
    const chat = new Chat(dir, id, what, { updatedAt: old, meta, block: 'a question card nobody closed', reported: true })
    for (let t = 1; t <= 4; t++) {
      chat.user()
      chat.step(result('shell::exec', 20_000), t <= 2 && 'idle')
      if (t === 1) card(chat, 'q_copied')
      chat.answer()
    }
    chat.close()
  }

  // Files with a line that cannot be read.
  for (const [id, what, reported, broken, torn] of [
    ['s_try_broken', 'a line that is no JSON', true, '{"type":"append","entry":{"kind":"mess\n'],
    ['s_try_broken_newer', 'a line of a version nobody knows', false, '{"type":"later","entry":{"id":"e_x"}}\n'],
    ['s_try_torn', 'a last line that was cut short', true, '', '{"type":"append","entry":{"kind":"mess'],
  ]) {
    const chat = new Chat(dir, id, what, { updatedAt: old, block: 'a line that cannot be read', reported })
    for (let t = 1; t <= 5; t++) {
      chat.user()
      chat.step(result('shell::exec', 20_000), t <= 3 && 'idle')
      if (t === 2 && broken) chat.raw(broken)
      chat.answer()
    }
    chat.close({ torn })
  }
  fs.chmodSync(path.join(dir, 's_try_old_1.jsonl'), 0o600)
}

/** Every kind of result that stays, among some that go. */
function mixed(dir, updatedAt) {
  const chat = new Chat(dir, 's_try_mixed', 'every kind of result', { updatedAt })
  const long = (words) => [{ type: 'text', text: words }]
  const base64 = Buffer.from(text(30_000).repeat(1)).toString('base64')
  const steps = {
    'a plain output': [result('shell::exec', 20_000), 'idle'],
    'a failed step': [result('shell::exec', 20_000, { is_error: true }), false],
    'exit code 1': [result('shell::exec', 20_000, { details: { exit_code: 1 } }), false],
    'timed out': [result('shell::exec', 20_000, { details: { exit_code: 0, timed_out: true } }), false],
    'killed': [result('shell::status', 20_000, { details: { status: 'killed' } }), false],
    'a picture': [result('browser::snapshot', 0, { content: [{ type: 'text', text: text(9_000) }, { type: 'image', mime: 'image/png', data: base64 }] }), false],
    'base64': [result('shell::exec', 0, { content: long(base64) }), false],
    'a data URI': [result('shell::exec', 0, { content: long(`${text(9_000)} data:image/png;base64,AAAA`) }), false],
    'an unlisted function': [result('web::fetch', 20_000), false],
    'an edit': [result('claude-code::Edit', 20_000), false],
    'a small output': [result('shell::exec', 2_000), false],
    'JSON cut short': [result('shell::exec', 0, { content: long(`{"rows": "${text(9_000).replaceAll('\n', ' ')}`) }), false],
    'with links to pull requests': [
      result('shell::exec', 0, { content: long(`${text(9_000)} https://github.com/example/made-up/pull/12 and https://github.com/example/made-up/issues/3`) }),
      'idle',
    ],
    'with an account': [result('browser::dynamic-fetch', 9_000, { details: { account: { id: 'acc-1' }, rows: [1, 2] } }), 'idle'],
  }
  chat.user()
  chat.kinds = {}
  for (const [kind, [message, goes]] of Object.entries(steps)) chat.kinds[kind] = chat.step(message, goes)
  chat.answer()
  for (let t = 0; t < 2; t++) {
    chat.user()
    chat.step(result('shell::exec', 20_000), false)
    chat.answer()
  }
  chat.close()
  chats.get('s_try_mixed').kinds = chat.kinds
}

/** A message was edited after the second turn: what both branches hold stays. */
function branches(dir, updatedAt) {
  const chat = new Chat(dir, 's_try_branches', 'a chat with another branch', { updatedAt })
  let fork
  for (let t = 1; t <= 2; t++) {
    chat.user()
    chat.step(result('shell::exec', 20_000), false)
    fork = chat.answer()
  }
  chat.user('the first wording')
  chat.step(result('shell::exec', 20_000), false)
  chat.answer()
  for (let t = 1; t <= 4; t++) {
    chat.user('the second wording', t === 1 ? { parent: fork } : {})
    chat.step(result('shell::exec', 20_000), t <= 2 && 'idle')
    chat.answer()
  }
  chat.close()
}
