// @vitest-environment jsdom
import { appendFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getTurnStatus } from '@/lib/backend/harness-send'
import { getIiiClient } from '@/lib/iii-client'
import {
  fetchTranscriptTail,
  getSession,
  listSessions,
  setSessionDraft,
} from '@/lib/sessions/api'
import type { SessionMeta } from '@/lib/sessions/types'
import type { Attachment } from '@/types/chat'
import { type ConversationsApi, useConversations } from './use-conversations'

vi.mock('@/lib/iii-client', () => ({ getIiiClient: vi.fn() }))
vi.mock('@/lib/sessions/api', async (original) => ({
  ...(await original<typeof import('@/lib/sessions/api')>()),
  listSessions: vi.fn(),
  getSession: vi.fn(),
  setSessionDraft: vi.fn(),
  fetchTranscriptTail: vi.fn(),
}))
type News = Record<string, (event: unknown) => void>
/** Every browser that is open hears the news. */
const heard = new Set<News>()
/** ALONE=1: the other browser alone is cut off, and the first one sends meanwhile. */
const ALONE = process.env.ALONE === '1'
/** EARLY=1 with it: the first one sends less than a second before the cut. */
const EARLY = process.env.EARLY === '1'
/** SLEEP=1: the other browser is a laptop that sleeps for minutes with the chat open. */
const SLEEP = process.env.SLEEP === '1'
/** OWN=1 with it: words of its own are typed there, too. */
const OWN = process.env.OWN === '1'
/** HUMAN=1 with it: seconds between the two devices, and who picks up the phone comes back to its page. */
const HUMAN = process.env.HUMAN === '1'
/** LATE=1: the words are typed when the laptop has no connection any more. */
const LATE = process.env.LATE === '1'
/** NOLOOK=1: the phone's page was in front all the time, so nothing makes it look. */
const NOLOOK = process.env.NOLOOK === '1'
/** What the first browser listens with. Everything else is the other one's. */
const mine = new Set<unknown>()
let isOtherCut = false
const news = (what: string, event: unknown) => {
  for (const one of [...heard])
    if (!isOtherCut || mine.has(one)) one[what]?.(event)
}
vi.mock('@/lib/sessions/events', () => ({
  subscribeSessionDirectory: (_c: unknown, h: News) => {
    heard.add(h)
    return () => void heard.delete(h)
  },
  subscribeSessionTranscript: () => () => {},
}))

let api: ConversationsApi
let root: Root
let close = () => {}
function Probe() {
  api = useConversations(undefined, false, true)
  return null
}
/** Another browser of the same person: it only looks. */
let other: ConversationsApi
let otherRoot: Root | null = null
let closeOther: (() => void) | null = null
function Other() {
  other = useConversations(undefined, false, true)
  return null
}
const TWO = process.env.TWO !== '0'
/** Breaks in the connection, for the version that follows the session over them. */
const BREAKS = process.env.BREAKS === '1'
const lines = new Set<(state: string) => void>()
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}
/** How long a save waits for its answer: 5 minutes on iii's main and in #2740,
    15 s in #2856, 5 s in the joined version. */
const PATIENCE = Number(process.env.PATIENCE ?? 5_000)
const SLOW = Number(process.env.SLOW ?? 3000)
const RUNS = Number(process.env.RUNS ?? 300)
const FROM = Number(process.env.FROM ?? 0)
const LOG = process.env.SHOW !== undefined

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function run(seed: number, withFile: boolean) {
  const random = rng(seed + 1)
  const t0 = Date.now()
  const log: string[] = []
  const say = (what: string) => {
    log.push(`${Date.now() - t0} ${what}`)
  }
  localStorage.clear()
  let draft: string | null = withFile ? 'first words' : null
  let files: string[] = withFile ? ['plan'] : []
  const meta = (): SessionMeta =>
    ({
      session_id: 's_1',
      title: 'Parsers',
      description: '',
      status: 'done',
      metadata: {},
      created_at: 1,
      updated_at: 1,
      message_count: 2,
      ...(draft ? { draft } : {}),
      ...(files.length
        ? {
            draft_attachments: files.map((id) => ({
              attachment_id: id,
              name: `${id}.txt`,
              mime: 'text/plain',
              size: 1,
              session_id: 's_1',
              sha256: 'x',
              created_at: 1,
            })),
          }
        : {}),
    }) as SessionMeta
  // Most answers are quick, some take long. The session does things in order.
  const pause = () => (random() < 0.6 ? random() * 60 : random() * SLOW)
  const after = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  let turn: Promise<unknown> = Promise.resolve()
  /** The session takes the saves in the order they came. */
  const inTurn = (work: () => void) => {
    const slow = pause()
    turn = turn.then(async () => {
      await after(slow)
      work()
    })
    return turn
  }
  const timedOut = (ms: number, what: string) =>
    new Promise<never>((_, no) =>
      setTimeout(() => no(new Error(`${what} timed out`)), ms),
    )
  vi.mocked(listSessions).mockResolvedValue([meta()])
  /** AWAY=1: until then no session-manager is there, as while it starts again. */
  let awayUntil = 0
  const isAway = () => Date.now() < awayUntil
  const missing = { code: 'function_not_found', message: 'not registered' }
  vi.mocked(getSession).mockImplementation(async () => {
    say('get asked')
    if (isAway()) throw missing
    const work = (async () => {
      await after(pause())
      const answer = meta()
      await after(pause())
      say(`get answered ${JSON.stringify(answer.draft ?? '')}`)
      return answer
    })()
    return Promise.race([work, timedOut(10_000, 'get')])
  })
  vi.mocked(setSessionDraft).mockImplementation(async (_id, text, ids) => {
    say(`set asked ${JSON.stringify(text)} ${ids}`)
    if (isAway()) {
      say('set REFUSED')
      throw missing
    }
    const work = (async () => {
      await inTurn(() => {
        draft = text || null
        if (ids) files = [...ids]
        say(`set done ${JSON.stringify(text)}`)
      })
      await after(pause())
      return { draft, attachments: [] } as never
    })()
    return Promise.race([work, timedOut(PATIENCE, 'set')])
  })
  /** Every message of the chat, as a session keeps them. */
  type Sent = { id: string; text: string; files: string[] }
  const messages: Sent[] = [{ id: 'e_1', text: 'the first question', files: [] }]
  /** Those that still wait until the agent has a moment. */
  let queue: Sent[] = []
  const messageOf = ({ text, files }: Sent) => ({
    role: 'user',
    content: [
      { type: 'text', text },
      ...files.map((id) => ({
        type: 'file',
        attachment_id: id,
        name: `${id}.txt`,
        mime: 'text/plain',
        size: 1,
      })),
    ],
  })
  vi.mocked(fetchTranscriptTail).mockImplementation(async () => {
    say('tail asked')
    await after(pause())
    const texts = [...messages]
    await after(pause())
    say('tail answered')
    return {
      items: texts.map((one, n) => ({
        entry_id: one.id,
        message: { ...messageOf(one), timestamp: n + 1 },
      })),
      hasMore: false,
    } as never
  })
  const metaNews = async () => {
    say('news of the record')
    await act(async () =>
      news('onMetaUpdated', {
        session_id: 's_1',
        title: 'Parsers',
        description: '',
        metadata: {},
        timestamp: Date.now(),
      }),
    )
  }
  const client = {
    call: async (name: string) => {
      if (name !== 'harness::status') throw missing
      await after(pause())
      return {
        queued: queue.map((one) => ({
          entry_id: one.id,
          channel: 'direct',
          message: { ...messageOf(one), timestamp: Date.now() },
        })),
      }
    },
    addConnectionStateListener: (listener: (state: string) => void) => {
      lines.add(listener)
      listener('connected')
      return () => void lines.delete(listener)
    },
  }
  vi.mocked(getIiiClient).mockResolvedValue(client as never)
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => {
    close = api.watchConversation('s_1')
  })
  isOtherCut = false
  mine.clear()
  for (const one of [...heard, ...lines]) mine.add(one)
  const wait = (ms: number) =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const text = () => api.getDraftText('s_1') ?? ''
  const ids = () => api.getDraftAttachments('s_1')?.map((a: Attachment) => a.id) ?? []
  let typed = withFile ? 'first words' : ''
  let wrong = ''
  let stale = ''
  /** What went out, and whether one of them stood in the box again. */
  const sent = new Set<string>()
  let sentBack = false
  const check = (when: string) => {
    if (!wrong && text() !== typed)
      sentBack = [...sent].some(
        (one) => text().includes(one) && !typed.includes(one),
      )
    if (!wrong && text() !== typed)
      wrong = `${when}: ${JSON.stringify(text())}, typed ${JSON.stringify(typed)}`
  }
  const write = async (next: string) => {
    // Key by key, as a person does, over what stands there.
    const start = next.length < 3 ? next.length : 3
    for (let n = start; n <= next.length; n += 3) {
      typed = next.slice(0, n)
      await act(async () => api.setDraftText('s_1', typed))
      check('typing')
      await wait(60 + random() * 120)
      check('between keys')
    }
    typed = next
    await act(async () => api.setDraftText('s_1', next))
    say(`typed ${JSON.stringify(next)}`)
  }
  let entry = 1
  const working = () =>
    act(async () =>
      news('onStatusChanged', {
        session_id: 's_1',
        status: 'working',
        previous_status: 'idle',
        timestamp: Date.now(),
        session_metadata: {},
      }),
    )
  const send = async () => {
    say(`SEND ${JSON.stringify(typed)}`)
    const words = typed
    sent.add(words)
    // A message has the files that were in the box.
    const along = (api.getDraftAttachments('s_1') ?? []).flatMap(
      (a: Attachment) => a.attachmentId ?? [],
    )
    typed = ''
    await act(async () => {
      api.setDraftAttachments('s_1', [], { reason: 'submit' })
      api.setDraftText('s_1', '')
    })
    void after(random() * 3000).then(metaNews)
    // Of this round alone: the page remembers between two rounds which ones waited.
    const one = { id: `e_${seed}_${withFile ? 'f' : 'd'}_${(entry += 1)}`, text: words, files: along }
    if (ALONE)
      void after(random() * 600)
        .then(() => {
          queue.push(one)
          say('QUEUED')
          return after(random() < 0.6 ? random() * 300 : random() * 15_000)
        })
        .then(async () => {
          queue = queue.filter((other) => other !== one)
          messages.push(one)
          say('OUT OF THE QUEUE')
          await working()
        })
    else void after(random() * 1500).then(() => messages.push(one))
    void after(random() * 1500).then(working)
  }
  const leave = async () => {
    if (closeOther) await act(async () => closeOther?.())
    closeOther = null
    if (otherRoot) await act(async () => otherRoot?.unmount())
    otherRoot = null
  }
  /** The other browser loads the page anew, or opens or leaves the chat. */
  const lookThere = async () => {
    vi.mocked(listSessions).mockResolvedValue([meta()])
    if (!otherRoot || random() < 0.5) {
      await leave()
      say(`OTHER loads, the draft is ${JSON.stringify(draft)}`)
      otherRoot = createRoot(document.createElement('div'))
      await act(async () => otherRoot?.render(<Other />))
    } else if (closeOther) {
      say('OTHER leaves the chat')
      await act(async () => closeOther?.())
      closeOther = null
    } else {
      say('OTHER opens the chat')
      await act(async () => {
        closeOther = other.watchConversation('s_1')
        // Its composer reports what it was filled with.
        const filled = other.getDraftText('s_1')
        if (filled) other.setDraftText('s_1', filled)
      })
    }
  }
  let n = 0
  /** The connection goes and comes back. With nothing unsent here, the phone
      may have written something meanwhile, which then stands here too. */
  const breakOff = async () => {
    await wait(8_000)
    await leave()
    const connect = (state: string) =>
      act(async () => {
        for (const line of [...lines]) line(state)
      })
    say('BREAK')
    await connect('disconnected')
    await wait(random() * 3_000)
    // Its save stands behind those from here, as in the session.
    await act(async () => {
      let done = false
      void turn.then(() => {
        done = true
      })
      while (!done) await vi.advanceTimersByTimeAsync(100)
    })
    if (!typed && !draft && random() < 0.7) {
      draft = `phone ${(n += 1)} wrote this`
      typed = draft
      say(`PHONE writes ${JSON.stringify(draft)}`)
    }
    await connect('connected')
    say('BACK')
    await wait(4 * SLOW + 12_000)
    check('after a break')
    if (wrong && process.env.LATER) {
      // Late or lost: what the session holds, and what a while and a look at the page bring.
      const seen = [`session ${JSON.stringify(draft)}`]
      await wait(60_000)
      seen.push(`a minute later ${JSON.stringify(text())}`)
      await act(async () => void window.dispatchEvent(new Event('focus')))
      await wait(40_000)
      seen.push(`after a focus ${JSON.stringify(text())}, session ${JSON.stringify(draft)}`)
      wrong += ` | ${seen.join(' | ')}`
    }
  }
  let sentInCut = 0
  /** The other browser's connection goes, this one sends, and it comes back. */
  const cutOther = async () => {
    const theirs = [...lines].filter((line) => !mine.has(line))
    if (!theirs.length || [...mine].some((one) => !heard.has(one as News) && !lines.has(one as never)))
      throw new Error('whose connection is whose is not clear')
    if (EARLY && typed) {
      const words = typed
      await send()
      await wait(random() * 900)
      // The second page asks what waits, as it does when a chat is open.
      if (random() < 0.7) {
        void getTurnStatus(client as never, 's_1')
        await wait(random() * 200)
      }
      if ((other.getDraftText('s_1') ?? '') === words) sentInCut += 1
    }
    const had = other.getDraftText('s_1') ?? ''
    say(`CUT OTHER, it shows ${JSON.stringify(had)}`)
    isOtherCut = true
    await act(async () => {
      for (const line of theirs) line('disconnected')
    })
    await wait(random() * 5_000)
    if (random() < 0.3) await write(`words ${(n += 1)} of this run`)
    if (typed && random() < (EARLY ? 0.3 : 0.85)) {
      if (had && typed.startsWith(had)) sentInCut += 1
      await send()
    }
    await wait(random() * 8_000)
    if (random() < 0.3) await write(`words ${(n += 1)} of this run`)
    isOtherCut = false
    await act(async () => {
      for (const line of [...lines].filter((one) => !mine.has(one))) line('connected')
    })
    say('BACK OTHER')
    await wait(4 * SLOW + 12_000)
    check('after the other was cut off')
    const shown = other.getDraftText('s_1') ?? ''
    say(`OTHER shows ${JSON.stringify(shown)}`)
    if (!wrong && shown && shown !== typed && [...sent].some((one) => one.startsWith(shown)))
      wrong = `the other browser shows SENT ${JSON.stringify(shown)} after it was cut off, typed ${JSON.stringify(typed)}`
  }
  /** A laptop sleeps with the chat open while the person goes on here. */
  const sleepRound = async () => {
    const minutes = (most: number) => wait(random() * most * 60_000)
    let last = typed
    const own: string[] = []
    const lost = (when: string) => {
      if (wrong) return
      if (!OWN) return check(when)
      if (last && !text().includes(last))
        wrong = `${when}: LOST here: ${JSON.stringify(text())} has no ${JSON.stringify(last)}`
    }
    const goOn = async () => {
      if (HUMAN) {
        await wait(3_000 + random() * 5_000)
        if (!NOLOOK) {
          await act(async () => void window.dispatchEvent(new Event('focus')))
          await wait(800 + random() * 2_000)
        }
      }
      if (typed && random() < 0.3) {
        const words = text()
        typed = words
        await send()
        last = ''
      } else {
        last = `words ${(n += 1)} of this run`
        if (OWN) {
          // In one go: what is joined with it meanwhile must not split a word.
          typed = text() ? `${text()} ${last}` : last
          await act(async () => api.setDraftText('s_1', typed))
          say(`typed on ${JSON.stringify(typed)}`)
        } else await write(last)
      }
      await wait(700)
      lost('while it sleeps or after')
    }
    const ownWords = async () => {
      const words = `laptop ${(n += 1)} wrote this`
      own.push(words)
      const there = other.getDraftText('s_1') ?? ''
      say(`LAPTOP types ${JSON.stringify(words)} after ${JSON.stringify(there)}`)
      await act(async () => other.setDraftText('s_1', there ? `${there} ${words}` : words))
      await wait(random() * 2_000)
    }
    const theirs = () => [...lines].filter((line) => !mine.has(line))
    const cut = async (isCut: boolean) => {
      if (isCut) isOtherCut = true
      else isOtherCut = false
      say(isCut ? 'CUT OTHER, it sleeps' : 'BACK OTHER, it wakes')
      await act(async () => {
        for (const line of theirs()) line(isCut ? 'disconnected' : 'connected')
      })
    }
    while (!otherRoot || !closeOther) await lookThere()
    await wait(4_000)
    if (random() < 0.8) await goOn()
    await wait(6_000)
    // It shows what is there: somebody was at it.
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await wait(10_000)
    lost('before it sleeps')
    if (OWN && (HUMAN ? !LATE : random() < 0.5)) await ownWords()
    if (HUMAN) await wait(2_000 + random() * 8_000)
    await cut(true)
    if (OWN && (HUMAN ? LATE : random() < 0.5)) await ownWords()
    for (let left = 1 + Math.floor(random() * 4); left && !wrong; left -= 1) {
      await goOn()
      await minutes(random() < 0.5 ? 0.3 : 5)
    }
    await minutes(8)
    await cut(false)
    await wait(random() * 20_000)
    for (let left = 1 + Math.floor(random() * 3); left && !wrong; left -= 1) {
      await goOn()
      const dice = random()
      if (dice < 0.2) await act(async () => void window.dispatchEvent(new Event('blur')))
      else if (dice < 0.4) await act(async () => void window.dispatchEvent(new Event('focus')))
      else if (dice < 0.7) {
        await lookThere()
        while (!otherRoot || !closeOther) await lookThere()
      } else if (dice < 0.85) {
        await cut(true)
        await minutes(1)
        await cut(false)
      }
      await wait(!HUMAN && random() < 0.5 ? random() * 1_500 : 5_000 + random() * 20_000)
      lost('after it woke')
    }
    await wait(60_000)
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await wait(30_000)
    lost('at rest')
    const inSession = draft ?? ''
    if (!wrong && (OWN ? !inSession.includes(last) : inSession !== typed))
      wrong = `the session holds ${JSON.stringify(inSession)}, typed ${JSON.stringify(OWN ? last : typed)}`
    // What was typed on the laptop is somewhere: in a box, in the session or sent.
    const places = [text(), inSession, other.getDraftText('s_1') ?? '', ...[...messages, ...queue].map((one) => one.text)]
    for (const words of own)
      if (!wrong && !places.some((one) => one.includes(words)))
{
        const since = log.slice(log.findIndex((line) => line.includes('LAPTOP types') && line.includes(words)))
        const has = (what: string, no = '') =>
          since.some((line) => line.includes(what) && line.includes(no || words))
        const cause = `${has(' set done ') ? 'was saved' : 'never saved'}, ${has(' typed on ') ? 'the phone had shown them' : 'the phone never showed them'}, ${has('OTHER loads', 'OTHER loads') ? 'laptop page loaded anew' : 'no page load'}`
        wrong = `LOST from the laptop (${cause}): ${JSON.stringify(words)}, it shows ${JSON.stringify(places[2])}`
      }
  }
  if (SLEEP) await sleepRound()
  else {
  if (TWO) await lookThere()
  if (withFile) {
    await wait(random() * 6000)
    check('opened')
    await send()
  }
  for (let step = 0; step < 7 && !wrong; step++) {
    if (TWO && random() < 0.5) await lookThere()
    if (BREAKS && random() < 0.3) await breakOff()
    if (ALONE && closeOther && random() < 0.6) await cutOther()
    if (wrong) break
    if (process.env.AWAY && random() < 0.35) {
      awayUntil = Date.now() + 500 + random() * 12_000
      say(`AWAY for ${awayUntil - Date.now()}`)
    }
    const dice = random()
    // Nothing can be sent meanwhile.
    if (isAway() && dice >= 0.55 && dice < 0.8) await wait(awayUntil - Date.now())
    if (dice < 0.55) await write(`words ${(n += 1)} of this run`)
    else if (dice < 0.8 && typed) await send()
    else if (dice < 0.9) await metaNews()
    else
      await act(async () => void window.dispatchEvent(new Event('focus')))
    await wait(random() < 0.5 ? random() * 1500 : 4500 + random() * 4000)
    check('later')
  }
  }
  await wait(Math.max(process.env.AWAY ? 75_000 : 25_000, 10 * SLOW))
  if (!OWN) check('at rest')
  if (!wrong && !OWN && (draft ?? '') !== typed)
    wrong = `the session holds ${JSON.stringify(draft)}, typed ${JSON.stringify(typed)}`
  if (!wrong && !SLEEP && withFile && ids().length) wrong = `the file is back: ${ids()}`
  // The other browser has the chat open and wrote nothing: it shows the same.
  if (!wrong && !OWN && process.env.OTHERS && otherRoot && closeOther) {
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await wait(10 * SLOW)
    const shown = other.getDraftText('s_1') ?? ''
    const wasSent = [...sent].some((one) => shown && one.startsWith(shown))
    const last = [...sent].at(-1)
    if (shown !== typed && wasSent)
      wrong = `the other browser shows SENT ${JSON.stringify(shown)}, typed ${JSON.stringify(typed)}, sent last ${JSON.stringify(last)}`
    // Nobody sent it: it was written over or deleted, and stays on purpose.
    else if (shown !== typed) stale = shown
  }
  await leave()
  await act(async () => close())
  await act(async () => root.unmount())
  heard.clear()
  lines.clear()
  // A closed page is gone, with everything it still waited for.
  vi.clearAllTimers()
  // Or it stands in the session, and comes with the next reload.
  const sentHeld =
    wrong.startsWith('the session') && sent.has(draft ?? '')
  return { wrong, log, sentBack, sentHeld, stale, sentInCut }
}

for (const withFile of [false, true])
  it(`nothing old comes back (${withFile ? 'a draft with a file' : 'empty'})`, async () => {
    const bad: string[] = []
    const sentSeeds: number[] = []
    const heldSeeds: number[] = []
    let unsent = 0
    // Rounds with a cut connection and rounds without one are counted apart.
    // After a cut the words stay where nobody can tell whether they were sent.
    const none = () => ({ rounds: 0, leftOnTheSecond: 0, backAtTheSender: 0, lostOrOther: 0 })
    const apart = { intact: none(), cut: none() }
    const keptAfterCut: string[] = []
    const faults: string[] = []
    const did = { sentInCut: 0, cutAlone: 0, breaks: 0, phone: 0, sends: 0, others: 0 }
    for (let seed = FROM; seed < FROM + RUNS; seed++) {
      const { wrong, log, sentBack, sentHeld, stale, sentInCut } = await run(seed, withFile)
      if (stale) unsent += 1
      for (const line of log) {
        if (line.endsWith(' BREAK')) did.breaks += 1
        if (line.includes(' PHONE writes')) did.phone += 1
        if (line.includes(' SEND ')) did.sends += 1
        if (line.includes(' OTHER ')) did.others += 1
      }
      const wasCut = log.some((line) => line.endsWith(' BREAK') || line.includes(' CUT OTHER'))
      did.sentInCut += sentInCut
      if (log.some((line) => line.includes(' CUT OTHER'))) did.cutAlone += 1
      const counts = apart[wasCut ? 'cut' : 'intact']
      counts.rounds += 1
      if (process.env.ALWAYS) console.log(`seed ${seed}\n${log.join('\n')}\n${wrong || 'RIGHT'}`)
      if (!wrong) continue
      if (wrong.startsWith('the other browser shows SENT')) counts.leftOnTheSecond += 1
      else if (sentBack || sentHeld) counts.backAtTheSender += 1
      else counts.lostOrOther += 1
      if (wasCut && wrong.startsWith('the other browser shows SENT'))
        keptAfterCut.push(`${seed}: ${wrong}`)
      else faults.push(`${seed}: ${wrong}`)
      if (sentBack) sentSeeds.push(seed)
      if (sentHeld) heldSeeds.push(seed)
      bad.push(`${seed}: ${wrong}`)
      if (bad.length === 1 || LOG) console.log(`seed ${seed}\n${log.join('\n')}\n${wrong}`)
    }
    // What went wrong: the phone's words don't show; something old is back in
    // the box; the session holds something else than the box.
    const kinds = { phoneMissing: 0, oldBack: 0, session: 0, other: 0 }
    for (const one of bad) {
      if (/: "", typed "phone/.test(one)) kinds.phoneMissing += 1
      else if (/the session holds/.test(one)) kinds.session += 1
      else if (/\\n\\n|typed ""/.test(one)) kinds.oldBack += 1
      else kinds.other += 1
    }
    const told = `(${unsent} rounds: the other browser keeps words nobody sent) SENT back in the box ${sentSeeds.length} [${sentSeeds.slice(0, 8)}], SENT still in the session ${heldSeeds.length} [${heldSeeds.slice(0, 8)}] ${JSON.stringify(kinds)} ${bad.length} of ${RUNS} went wrong (${withFile ? 'file' : 'empty'}, ${JSON.stringify(did)})\n${bad.slice(0, 12).join('\n')}`
    const causes: Record<string, number> = {}
    for (const one of bad) {
      const cause = /LOST from the laptop \((.*?)\)/.exec(one)?.[1] ?? (/LOST here/.test(one) ? 'the PHONE\'s newest words' : 'other')
      causes[cause] = (causes[cause] ?? 0) + 1
    }
    const split = `CAUSES (${withFile ? 'file' : 'empty'}): ${bad.length} of ${RUNS} ${JSON.stringify(causes)}\nAPART (${withFile ? 'file' : 'empty'}): INTACT ${JSON.stringify(apart.intact)}; CUT ${JSON.stringify(apart.cut)}; ${JSON.stringify(did)} ; left after a cut: ${keptAfterCut.slice(0, 6).join(' / ')}`
    console.log(`${told}\n${split}`)
    const phone = bad.filter((one) => one.includes('LOST here')).map((one) => one.split(':')[0])
    if (process.env.TOLD)
      appendFileSync(process.env.TOLD, `${told}\n${split}\nPHONE SEEDS ${phone.join(' ')}\n`)
    expect(faults).toEqual([])
  }, 600_000)
