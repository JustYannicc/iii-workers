import { type ChildProcess, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { registerWorker } from 'iii-browser-sdk'
import { expect, openSession, test } from './harness-stack'

// The first message goes out from the page, as a person sends it: this fixture
// is the one that is made for that.
test.use({
  scenario: 'console-streamed-text',
  viewport: { width: 1440, height: 1000 },
  colorScheme: 'dark',
  trace: 'off',
  video: 'off',
})
test.setTimeout(1_080_000)

const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
/** Set once the fifth part is in the commit: a sub-agent's chat says where to
 *  write. */
const FIFTH = process.env.TRY_FIFTH === '1'
const FIRST_ANSWER = 'console fixture complete'
const WIDE = { width: 1440, height: 1000 }
const PHONE = { width: 390, height: 844 }
const CODEX_MODES = [
  'read-only',
  'workspace-write',
  'agent',
  'agent-full-access',
]

type Json = Record<string, unknown>
interface Message {
  role?: string
  content?: unknown
  function_call_id?: string
}
interface Session {
  session_id: string
  title?: string
  status?: string
  metadata?: Json & { subagent_display?: { name?: string } }
}
interface Card {
  question_id: string
  session_id: string
  state: string
  outcome?: string
  deliver_to?: string
  questions: { question: string; options: { label: string }[] }[]
}
interface Spawn {
  name: string
  task: string
  harness?: string
}
/** What the scripted model does with the words it was sent last. */
interface Reply {
  /** What it says, or says once the sub-agents it starts were started. */
  said: string
  spawns?: Spawn[]
  /** It has said the words, and isn't done while `held` has this name. */
  hold?: string
}

test('sub-agents: how many, how they end, in Codex, and in the header', async ({
  page,
  stack,
}) => {
  mkdirSync(PICS, { recursive: true })
  const dir = realpathSync(mkdtempSync('/tmp/try-'))
  const { id: model, provider } = stack.ready.model
  const say = (...words: unknown[]) =>
    console.log(
      'TRY',
      ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))),
    )
  const until = async <T>(
    what: string,
    read: () => Promise<T | undefined | false> | T | undefined | false,
    ms = 45_000,
  ): Promise<T> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const got = await read()
      if (got) return got
      await page.waitForTimeout(400)
    }
    throw new Error(`never: ${what}`)
  }
  /** Nothing to wait for: what must not come has this long to come. */
  const stays = (ms = 6_000) => page.waitForTimeout(ms)

  // ── The scripted model ────────────────────────────────────────────────────
  // Past the fixture's one answer the stack's model asks this function, part by
  // part (test-double.patch), so the "agent" of each chat is written here.
  const replies = new Map<string, Reply>()
  const asked: { session_id: string; messages: Message[] }[] = []
  const held = new Set<string>()
  const running = new Map<string, Reply>()
  const wordsOf = (message: Message | undefined): string => {
    const { content } = message ?? {}
    if (typeof content === 'string') return content
    return (Array.isArray(content) ? (content as Json[]) : [])
      .map((block) => (typeof block.text === 'string' ? block.text : ''))
      .join('\n')
  }
  /** What the harness tells the model beside what was said in the chat. */
  const ADVICE =
    /^(<discovery_assist|NOTE: |Available skills changed|The available skills|Skill guidance)/
  const replyTo = (messages: Message[]): Reply => {
    const at = messages
      .map((m) => m.role === 'user' && !ADVICE.test(wordsOf(m)))
      .lastIndexOf(true)
    const words = wordsOf(messages[at])
    const reply = [...replies].find(([when]) => words.includes(when))?.[1]
    if (!reply) return { said: 'Noted.' }
    const started = messages
      .slice(at + 1)
      .some((m) => m.role === 'function_result')
    return started ? { ...reply, spawns: undefined } : reply
  }
  let calls = 0
  const message = (content: Json[], stop_reason: string) => ({
    role: 'assistant',
    content,
    stop_reason,
    usage: { input: 9, output: 3 },
    model,
    provider,
    timestamp: Date.now(),
  })
  const modelWorker = registerWorker(stack.ready.engine_url)
  modelWorker.registerFunction(
    'try::model',
    async (payload) => {
      const { request_id, session_id, messages, part } = payload as {
        request_id: string
        session_id: string
        messages: Message[]
        part: number
      }
      const done = (content: Json[], stop_reason: string) => ({
        frames: [{ type: 'done', message: message(content, stop_reason) }],
        response: { ok: true, provider, model, stop_reason },
      })
      if (part === 0) {
        asked.push({ session_id, messages })
        const reply = replyTo(messages)
        if (reply.spawns)
          return done(
            reply.spawns.map(({ name, task, harness }) => {
              calls += 1
              return {
                type: 'function_call',
                id: `call-${calls}`,
                function_id: 'agent_call',
                arguments: {
                  function: 'harness::spawn',
                  payload: { task, display: { name }, harness },
                },
              }
            }),
            'function_call',
          )
        if (!reply.hold)
          return done([{ type: 'text', text: reply.said }], 'end')
        // It has begun to write, and is still at it.
        held.add(reply.hold)
        running.set(request_id, reply)
        return {
          frames: [
            { type: 'start', partial: message([], 'end') },
            {
              type: 'text_start',
              partial: message([{ type: 'text', text: '' }], 'end'),
            },
            { type: 'text_delta', delta: reply.said.slice(0, 4) },
          ],
        }
      }
      const reply = running.get(request_id) as Reply
      if (part === 1) {
        // Words that come right after others are shown with the next ones.
        await new Promise((resolve) => setTimeout(resolve, 600))
        return {
          frames: [{ type: 'text_delta', delta: reply.said.slice(4) }],
        }
      }
      while (held.has(reply.hold as string))
        await new Promise((resolve) => setTimeout(resolve, 100))
      return done([{ type: 'text', text: reply.said }], 'end')
    },
    { metadata: { internal: true } },
  )
  const askedIn = (session_id: string) =>
    asked.filter((call) => call.session_id === session_id)
  /** What came back from the calls the model made in this chat. */
  const results = (session_id: string) =>
    (askedIn(session_id).at(-1)?.messages ?? [])
      .filter((m) => m.role === 'function_result')
      .map(wordsOf)

  // ── What the workers say ──────────────────────────────────────────────────
  const sessions = async (metadata?: Json) =>
    (
      (await stack.invoke('session::list', { metadata, limit: 200 })) as {
        sessions: Session[]
      }
    ).sessions
  const nameOf = (session: Session) =>
    session.metadata?.subagent_display?.name ?? session.title ?? ''
  const childrenOf = async (parent: string) =>
    sessions({ parent_session_id: parent })
  const namesUnder = async (parent: string) =>
    (await childrenOf(parent)).map(nameOf).sort()
  const childNamed = (parent: string, name: string) =>
    until(`${name} has a chat`, async () =>
      (await childrenOf(parent)).find((child) => nameOf(child) === name),
    )
  const statusOf = async (session_id: string) =>
    (
      (await stack.invoke('session::get', { session_id })) as {
        meta: { status?: string }
      }
    ).meta.status
  const idle = (session_id: string) =>
    until(
      'the turn is over',
      async () => (await statusOf(session_id)) !== 'working',
    )
  /** How the last turn of an iii chat stands, as its harness says it. */
  const turnOf = async (session_id: string) =>
    (
      (await stack.invoke('harness::status', { session_id })) as {
        status?: string
      } | null
    )?.status
  const said = async (session_id: string, role: string) =>
    (
      (await stack.invoke('session::messages', {
        session_id,
        limit: 200,
      })) as { messages: { message?: Message }[] }
    ).messages.flatMap(({ message: m }) =>
      m?.role === role ? [wordsOf(m)] : [],
    )
  /** What the harness told the chat's agent of its sub-agents. */
  const reports = async (session_id: string) =>
    (await said(session_id, 'user')).filter((words) =>
      words.startsWith('[notification]'),
    )
  const openCards = async (session_id: string) =>
    (
      (await stack.invoke('harness::ask::list', {
        session_id,
        state: 'open',
      })) as { entries: Card[] }
    ).entries
  const perDay = async (max_children_per_day: number) => {
    const { value } = (await stack.invoke('configuration::get', {
      id: 'harness',
      raw: true,
    })) as { value: Json }
    await stack.invoke('configuration::set', {
      id: 'harness',
      value: { ...value, max_children_per_day },
    })
    // The harness hears of it a moment later, and says so nowhere.
    await page.waitForTimeout(2_000)
  }
  /** A chat of the person's own, with nothing in it yet. */
  const newChat = async (key: string, title: string) => {
    const session_id = `${stack.ready.session.id}-${key}`
    await stack.invoke('session::ensure', {
      session_id,
      title,
      harness: 'iii',
      metadata: {
        surface: 'console',
        model: `${provider}::${model}`,
        title_manual: true,
      },
    })
    return session_id
  }
  const tell = (session_id: string, words: string, root?: string) =>
    stack.invoke('harness::send', {
      session_id,
      message: words,
      model,
      provider,
      options: {
        functions: { allow: ['*'], deny: [], expose: 'agent_call' },
        ...(root ? { metadata: { fs_scope: { root } } } : {}),
      },
    })

  // ── What the page shows ───────────────────────────────────────────────────
  const shot = (p: Page, name: string) =>
    p.screenshot({ path: `${PICS}/${name}.png` })
  const chat = (p: Page, id: string) =>
    p.locator(`[data-chat-session-id="${id}"]:visible`).first()
  const listed = (p: Page, id: string) =>
    p.locator(`[data-conversation-id="${id}"]`).first()
  /** Opens a chat from the list; sub-agents that are done are folded there. */
  const open = async (p: Page, id: string) => {
    if (!(await chat(p, id).count())) {
      // The list folds a sub-agent once it is done, also under the click.
      await until('it opens from the list', async () => {
        const row = listed(p, id)
        if (await row.isVisible()) {
          const label = (await row.getAttribute('aria-label')) ?? ''
          // The start of the title: the row's own buttons cover its end.
          await row
            .getByText(label.replace(/^open /, ''), { exact: true })
            .first()
            .click({ position: { x: 4, y: 4 }, timeout: 3_000 })
            .catch(() => undefined)
        } else {
          const fold = p.getByRole('button', {
            name: /^show \d+ inactive sub-agents$/,
          })
          for (const button of await fold.all())
            await button.click({ timeout: 2_000 }).catch(() => undefined)
        }
        return (await chat(p, id).count()) > 0
      })
    }
    await expect(chat(p, id)).toHaveAttribute(
      'data-chat-session-hydrated',
      'true',
    )
  }
  const resize = async (p: Page, size: typeof WIDE) => {
    await p.setViewportSize(size)
    await p.waitForTimeout(1_200)
  }
  const scheme = async (p: Page, colorScheme: 'dark' | 'light') => {
    await p.emulateMedia({ colorScheme })
    await p.waitForTimeout(500)
  }
  const fits = async (p: Page) =>
    expect(
      await p.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0)
  const question = (id: string, words: string) =>
    chat(page, id)
      .locator('form[aria-label="Questions from the agent"]')
      .filter({ hasText: words })
      .last()
  /** Picks one answer of a card and sends it, as a person does. */
  const answer = async (id: string, words: string, choice: string) => {
    const card = question(id, words)
    const send = card.getByRole('button', { name: 'Send', exact: true })
    // Nothing is chosen for the person beforehand.
    await expect(send).toBeDisabled()
    // Its label takes the click; the words in it let it through.
    await card
      .locator('label')
      .filter({ has: page.getByText(choice, { exact: true }) })
      .click()
    await expect(send).toBeEnabled()
    await send.click()
  }
  const stop = (id: string) =>
    chat(page, id).getByRole('button', { name: 'stop generating' }).click()

  // ── The scripted agents of other programs ─────────────────────────────────
  const file = (agent: string, name: string) => path.join(dir, agent, name)
  const LAST_WORDS = 'The notes are written. Nothing else was touched.'
  const select = (
    id: string,
    name: string,
    currentValue: string,
    values: string[],
  ) => ({
    id,
    name,
    category: id,
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  })
  const scripts: Record<string, Json> = {
    // Codex's modes, and it starts in the one that asks nobody.
    careful: {
      answers: {
        'session/new': {
          result: {
            sessionId: 'fake-1',
            configOptions: [
              select('model', 'Model', 'fake-smart', ['fake-smart']),
              select('mode', 'Mode', 'agent', CODEX_MODES),
            ],
          },
        },
        'session/prompt': { result: { stopReason: 'end_turn' } },
      },
      // Asked, then answered: only then the last words, and the turn's end.
      ask_before: {
        'session/prompt': {
          toolCall: {
            toolCallId: 'write-1',
            title: 'Write notes.md',
            kind: 'edit',
          },
          options: [
            { optionId: 'yes-once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'no', name: 'Reject', kind: 'reject_once' },
          ],
        },
      },
      before: {
        'session/prompt': [
          {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: LAST_WORDS },
          },
        ],
      },
    },
    // The scripted agent's own modes, `default` and `auto`.
    plain: {},
  }
  const row = (key: string, name: string, cwd: string) => ({
    name,
    command: path.join(BIN, 'fake-acp-agent'),
    cwd,
    env: {
      FAKE_ACP_SCRIPT: file(key, 'script.json'),
      FAKE_ACP_LOG: file(key, 'frames.jsonl'),
    },
  })
  /** Every frame the agent got, as it wrote them down itself. */
  const frames = (key: string): Json[] =>
    existsSync(file(key, 'frames.jsonl'))
      ? readFileSync(file(key, 'frames.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Json)
      : []
  const processes: ChildProcess[] = []
  /** The real worker, with settings that are there before it starts. */
  const startAgents = async (work: string) => {
    for (const [key, script] of Object.entries(scripts)) {
      mkdirSync(path.join(dir, key))
      writeFileSync(file(key, 'script.json'), JSON.stringify(script))
    }
    await stack.invoke('configuration::register', {
      id: 'acp-client',
      name: 'acp-client',
      description: 'Agent CLIs you can use in chat.',
      schema: { type: 'object' },
      initial_value: {
        agents: {
          careful: row('careful', 'Careful Agent', work),
          plain: row('plain', 'Plain Agent', work),
        },
        // Nothing real is looked for, and nothing real is started.
        auto_detect: false,
        login_shell_path: false,
        iii_cli: false,
      },
    })
    const log = openSync(path.join(PICS, 'acp-client.log'), 'a')
    processes.push(
      spawn(path.join(BIN, 'acp-client'), ['--url', stack.ready.engine_url], {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          LANG: 'C.UTF-8',
          RUST_LOG: 'info',
          III_CONFIG_NAME: 'acp-client',
          III_TELEMETRY_ENABLED: 'false',
        },
        stdio: ['ignore', log, log],
      }),
    )
  }
  const harness = async (id: string) => {
    const { harnesses } = (await stack.invoke(
      'harness::harnesses::list',
      {},
    )) as {
      harnesses: {
        id: string
        state: string
        capabilities: { delegation?: boolean }
      }[]
    }
    return harnesses.find((entry) => entry.id === id)
  }

  /** Registers a made-up agent and sees whether the harness lists it. */
  let probes = 0
  const deaf: string[] = []
  const hears = async (after: string) => {
    probes += 1
    const id = `probe-${probes}`
    const probe = modelWorker.registerFunction(
      `${id}::harness::describe`,
      async () => ({ id, name: `Probe ${probes}`, state: 'soon' }),
      { metadata: { internal: true } },
    )
    const began = Date.now()
    const heard = await until('it is listed', () => harness(id), 8_000).then(
      () => true,
      () => false,
    )
    say('PROBE', `after ${after}:`, heard ? `listed after ${Date.now() - began} ms` : 'NOT LISTED')
    if (!heard) deaf.push(after)
    probe.unregister()
  }

  // Each step stands on its own, so that one run shows everything that is wrong.
  const failed: string[] = []
  /** `goOn`: whoever is at work stays so, for the next step. */
  const step = async (name: string, run: () => Promise<void>, goOn = false) => {
    say('STEP', name)
    let ok = false
    try {
      await run()
      ok = true
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await shot(page, `failed-${name.split('.')[0]}`).catch(() => undefined)
    }
    if (!(ok && goOn)) held.clear()
    await hears(`step ${name.split('.')[0]}`)
    await resize(page, WIDE).catch(() => undefined)
    await scheme(page, 'dark').catch(() => undefined)
  }

  try {
    page.setDefaultTimeout(20_000)
    await openSession(page, stack)
    const composer = page.getByLabel('message composer').first()
    await composer.fill(stack.ready.message)
    await composer.press('Enter')
    await until('iii answers', async () =>
      (await said(stack.ready.session.id, 'assistant')).some((words) =>
        words.includes(FIRST_ANSWER),
      ),
    )
    await idle(stack.ready.session.id)
    await until('the scripted model can be asked', () =>
      stack
        .invoke('try::model', {
          request_id: 'ready',
          session_id: 'ready',
          messages: [],
          part: 0,
        })
        .then(
          () => true,
          () => false,
        ),
    )

    const work = path.join(dir, 'notes')
    mkdirSync(work)
    await startAgents(work)
    await hears('the start')

    // ── Count ───────────────────────────────────────────────────────────────
    const count = await newChat('count', 'Tidy the parser')
    const COUNTED = (n: number) =>
      `This chat and its sub-agents started ${n} sub-agents in the last 24 hours. Start more?`
    for (const [task, hold] of [
      ['Read the parser.', 'reader'],
      ['Write down what is missing.', 'writer'],
      ['Check the examples.', 'checker'],
    ])
      replies.set(task, { said: 'I have begun.', hold })
    replies.set('Get three helpers', {
      said: 'All three are at work.',
      spawns: [
        { name: 'Reader', task: 'Read the parser.' },
        { name: 'Writer', task: 'Write down what is missing.' },
        { name: 'Checker', task: 'Check the examples.' },
      ],
    })
    replies.set('Get one more', {
      said: 'Then I go on with the three I have.',
      spawns: [{ name: 'Fourth', task: 'Look at it once more.' }],
    })

    await step(
      '1. With two a day the third sub-agent waits for the person, who allows this one.',
      async () => {
        await perDay(2)
        await open(page, count)
        await tell(count, 'Get three helpers for the parser.')
        const card = question(count, COUNTED(2))
        await expect(card).toBeVisible({ timeout: 45_000 })
        await expect(card).toContainText('Checker')
        for (const choice of [
          'Start up to 2 more',
          'Only this one',
          "Don't start it",
        ])
          await expect(card.getByText(choice, { exact: true })).toBeVisible()
        const cards = await openCards(count)
        expect(cards.map((c) => c.questions[0].question)).toEqual([COUNTED(2)])
        await stays(3_000)
        expect(await namesUnder(count)).toEqual(['Reader', 'Writer'])
        await card.scrollIntoViewIfNeeded()
        await shot(page, '01-card-wide')
        await resize(page, PHONE)
        await expect(card).toBeVisible()
        await card.scrollIntoViewIfNeeded()
        await expect(
          card.getByText('Only this one', { exact: true }),
        ).toBeInViewport({ ratio: 1 })
        await fits(page)
        await shot(page, '01-card-phone')
        await resize(page, WIDE)

        await answer(count, COUNTED(2), 'Only this one')
        await childNamed(count, 'Checker')
        expect(await namesUnder(count)).toEqual(['Checker', 'Reader', 'Writer'])
        expect(await openCards(count)).toEqual([])
        await until('the agent goes on', async () =>
          (await said(count, 'assistant')).includes('All three are at work.'),
        )
        for (const child of await childrenOf(count))
          await expect(listed(page, child.session_id)).toBeVisible()
        await shot(page, '01-three-at-work')
      },
      // One that ended would tell the agent, in the middle of the next step.
      true,
    )
    await step(
      '2. The next one waits again, and a no starts nothing.',
      async () => {
        const before = await namesUnder(count)
        expect(before).toEqual(['Checker', 'Reader', 'Writer'])
        await open(page, count)
        await idle(count)
        await tell(count, 'Get one more, please.')
        await expect(question(count, COUNTED(3))).toBeVisible({
          timeout: 45_000,
        })
        await question(count, COUNTED(3)).scrollIntoViewIfNeeded()
        await shot(page, '02-asked-again')
        await answer(count, COUNTED(3), "Don't start it")
        await until('the agent goes on without it', async () =>
          (await said(count, 'assistant')).includes(
            'Then I go on with the three I have.',
          ),
        )
        const told = results(count).at(-1) ?? ''
        say('the agent was told', told)
        expect(told).toContain('The person said no to starting more sub-agents')
        expect(told).toContain('Work with the sub-agents you have')
        await stays(3_000)
        expect(await namesUnder(count)).toEqual(before)
        expect(await openCards(count)).toEqual([])
        await shot(page, '02-not-started')
      },
    )
    await step("3. The number is in the harness's settings.", async () => {
      await perDay(2)
      await page.goto(`${stack.consoleUrl}/#/configuration/workers/harness`)
      const setting = page.locator('[data-path="max_children_per_day"]')
      const field = setting.getByRole('spinbutton', {
        name: 'Sub-agents per day',
      })
      await expect(field).toBeVisible()
      await expect(field).toHaveValue('2')
      await expect(
        setting.getByText('Past this, the chat asks you. Zero never asks.'),
      ).toBeVisible()
      await field.scrollIntoViewIfNeeded()
      await shot(page, '03-settings')
    })
    // What follows starts more than two, and is about something else.
    await perDay(60)
    await page.goto(stack.consoleUrl)
    await page.reload()
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible()

    // ── Reports ─────────────────────────────────────────────────────────────
    const SO_FAR = 'I have read three of the nine tests.'
    replies.set('Go through the tests.', { said: SO_FAR, hold: 'tester' })
    replies.set('Have the tests looked at', {
      said: 'Somebody is on it.',
      spawns: [{ name: 'Tester', task: 'Go through the tests.' }],
    })
    replies.set('was stopped by the person', {
      said: 'Then I leave the tests as they are.',
    })
    await step(
      '4. The person stops a sub-agent alone, and its parent hears of it once.',
      async () => {
        const parent = await newChat('tests', 'Look after the tests')
        await tell(parent, 'Have the tests looked at.')
        const { session_id: child } = await childNamed(parent, 'Tester')
        await until('the parent said so', async () =>
          (await said(parent, 'assistant')).includes('Somebody is on it.'),
        )
        await open(page, child)
        await expect(chat(page, child).getByText(SO_FAR).first()).toBeVisible()
        expect(await turnOf(child)).toBe('running')
        expect(await reports(parent)).toEqual([])
        await shot(page, '04-at-work')
        await stop(child)
        await until(
          'the sub-agent is stopped',
          async () => (await turnOf(child)) === 'cancelled',
        )
        await shot(page, '04-stopped')
        const [report] = await until('its parent hears of it', async () => {
          const got = await reports(parent)
          return got.length > 0 && got
        })
        say('report', report)
        expect(report).toContain(`child ended: session ${child}`)
        expect(report).toContain('status=cancelled')
        expect(report).toContain('Tester was stopped by the person')
        expect(report).toContain('did not finish its task')
        expect(report).toContain(SO_FAR)
        expect(report).toContain('do not start this task again')
        const reply = 'Then I leave the tests as they are.'
        await until('the parent answers', async () =>
          (await said(parent, 'assistant')).includes(reply),
        )
        await stays()
        expect(await reports(parent)).toHaveLength(1)
        expect(await namesUnder(parent)).toEqual(['Tester'])
        await open(page, parent)
        await expect(chat(page, parent).getByText(reply).first()).toBeVisible()
        await shot(page, '04-the-parent-answers')
      },
    )
    replies.set('Read the first half.', { said: 'Page one.', hold: 'first' })
    replies.set('Read the second half.', { said: 'Page ten.', hold: 'second' })
    replies.set('Have the manual read', {
      said: 'I read along.',
      hold: 'along',
      spawns: [
        { name: 'First half', task: 'Read the first half.' },
        { name: 'Second half', task: 'Read the second half.' },
      ],
    })
    await step(
      "5. Stop in the parent's chat stops them all, and no report comes.",
      async () => {
        const parent = await newChat('manual', 'Read the manual')
        await tell(parent, 'Have the manual read.')
        const both = [
          (await childNamed(parent, 'First half')).session_id,
          (await childNamed(parent, 'Second half')).session_id,
        ]
        await open(page, parent)
        await expect(
          chat(page, parent).getByText('I read along.').first(),
        ).toBeVisible()
        await until('both have begun', () =>
          both.every((id) => askedIn(id).length === 1),
        )
        for (const id of [parent, ...both])
          expect(await turnOf(id)).toBe('running')
        await shot(page, '05-at-work')
        const before = askedIn(parent).length
        await stop(parent)
        await until('all three are stopped', async () => {
          const turns = await Promise.all([parent, ...both].map(turnOf))
          return turns.every((turn) => turn === 'cancelled')
        })
        await stays()
        expect(await reports(parent)).toEqual([])
        expect(askedIn(parent)).toHaveLength(before)
        await shot(page, '05-all-stopped')
      },
    )

    // ── Codex ───────────────────────────────────────────────────────────────
    const elsewhere = await newChat('elsewhere', 'Write the notes')
    replies.set('Let the careful one write', {
      said: 'It is writing.',
      spawns: [
        {
          name: 'Note taker',
          task: 'Write the notes down in notes.md.',
          harness: 'acp-careful',
        },
      ],
    })
    replies.set('child Note taker finished', { said: 'The notes are there.' })
    replies.set('Let the plain one write', {
      said: 'Then I write them down here.',
      spawns: [
        {
          name: 'Plain note taker',
          task: 'Write the notes down in notes.md.',
          harness: 'acp-plain',
        },
      ],
    })
    /** When an agent never gets ready: what each of the three says. */
    const whyNot = async () => {
      const { harnesses } = (await stack.invoke(
        'harness::harnesses::list',
        {},
      )) as { harnesses: Json[] }
      say('listed', harnesses.map(({ id, state, detail }) => ({ id, state, detail })))
      for (const key of ['careful', 'plain'])
        say(
          `acp-${key}`,
          await stack
            .invoke(`acp-${key}::harness::describe`, {})
            .catch((error: unknown) => String((error as Error).message)),
          frames(key).map((frame) => frame.method ?? 'answer'),
        )
      say('worker ended', processes[0]?.exitCode ?? null, processes[0]?.signalCode ?? null)
      say(readFileSync(path.join(PICS, 'acp-client.log'), 'utf8').slice(-3_000))
    }
    await step(
      "6. A sub-agent in an agent with Codex's modes asks before it writes.",
      async () => {
        await until(
          'the careful one says that it runs sub-agents',
          async () => {
            const entry = await harness('acp-careful')
            return entry?.state === 'ready' && entry.capabilities.delegation
          },
        ).catch(async (error) => {
          await whyNot()
          throw error
        })
        await tell(elsewhere, 'Let the careful one write the notes.', work)
        const { session_id: child } = await childNamed(elsewhere, 'Note taker')
        const [asks] = await until('it asks', async () => {
          const cards = await openCards(child)
          return cards.length > 0 && cards
        })
        say('card', asks.questions[0])
        expect(asks.questions[0].question).toBe('Write notes.md')
        // It was put in the mode that asks before it got its task.
        const got = frames('careful')
        const mode = got.findIndex(
          (frame) =>
            frame.method === 'session/set_config_option' &&
            (frame.params as Json).value === 'read-only',
        )
        const prompt = got.findIndex((f) => f.method === 'session/prompt')
        expect(mode).toBeGreaterThan(-1)
        expect(mode).toBeLessThan(prompt)
        await open(page, child)
        const card = question(child, 'Write notes.md')
        await expect(card).toBeVisible()
        await card.scrollIntoViewIfNeeded()
        await shot(page, '06-asks')
        await stays(3_000)
        // Nothing goes on, and nobody hears anything, before the answer.
        const outcomes = () =>
          frames('careful').flatMap((frame) => {
            const { outcome } = (frame.result ?? {}) as { outcome?: Json }
            return outcome ? [outcome] : []
          })
        expect(outcomes()).toEqual([])
        expect(await said(child, 'assistant')).not.toContain(LAST_WORDS)
        expect(await reports(elsewhere)).toEqual([])

        await answer(child, 'Write notes.md', 'Allow once')
        await until('the agent has the answer', () => outcomes().length > 0)
        expect(outcomes()).toEqual([
          { outcome: 'selected', optionId: 'yes-once' },
        ])
        const [report] = await until('the parent hears of it', async () => {
          const all = await reports(elsewhere)
          return all.length > 0 && all
        })
        say('report', report)
        expect(report).toContain('child Note taker finished')
        expect(report).toContain(
          `<sub_agent_reply>\n${LAST_WORDS}\n</sub_agent_reply>`,
        )
        await until('the parent answers', async () =>
          (await said(elsewhere, 'assistant')).includes('The notes are there.'),
        )
        await expect(
          chat(page, child).getByText(LAST_WORDS).first(),
        ).toBeVisible()
        await shot(page, '06-allowed')
        await open(page, elsewhere)
        await expect(
          chat(page, elsewhere).getByText('The notes are there.').first(),
        ).toBeVisible()
        await shot(page, '06-the-parent-answers')
      },
    )
    await step(
      '7. An agent without those modes gets none, and the refusal names what works.',
      async () => {
        const entry = await until('the plain one is ready', async () => {
          const found = await harness('acp-plain')
          return found?.state === 'ready' && found
        })
        expect(entry.capabilities.delegation ?? false).toBe(false)
        const before = await namesUnder(elsewhere)
        await idle(elsewhere)
        await tell(elsewhere, 'Let the plain one write the notes.', work)
        await until('the agent goes on without it', async () =>
          (await said(elsewhere, 'assistant')).includes(
            'Then I write them down here.',
          ),
        )
        const told = results(elsewhere).at(-1) ?? ''
        say('the agent was told', told)
        expect(told).toContain('Plain Agent cannot run a sub-agent')
        expect(told).toContain('These can: Careful Agent (`acp-careful`)')
        expect(await namesUnder(elsewhere)).toEqual(before)
        expect(
          frames('plain').filter((f) => f.method === 'session/prompt'),
        ).toEqual([])
        await open(page, elsewhere)
        await shot(page, '07-refused')
      },
    )

    // ── Header ──────────────────────────────────────────────────────────────
    const SHOP = 'Corner Shop'
    const PLAN = 'Plan the shop window'
    const CHILD = 'Measure the window'
    const shop = path.join(dir, 'shop')
    mkdirSync(shop)
    replies.set('How wide is it?', { said: 'I am measuring.', hold: 'measure' })
    replies.set('Have the window measured', {
      said: 'It is being measured.',
      spawns: [{ name: CHILD, task: 'How wide is it?' }],
    })
    const crumbs = (p: Page, id: string) =>
      chat(p, id).getByRole('navigation', { name: 'Chat breadcrumb' })
    const parentCrumb = (p: Page, id: string) =>
      crumbs(p, id).locator('[data-origin-crumb]')
    /** Project, parent and title stand in this order, inside the pane. */
    const inOrder = async (p: Page, id: string) => {
      const boxes = await Promise.all(
        [
          '[data-project-crumb]',
          '[data-origin-crumb]',
          '[data-chat-title]',
        ].map((part) => crumbs(p, id).locator(part).boundingBox()),
      )
      say('crumbs', boxes)
      const width = p.viewportSize()?.width ?? 0
      let last = 0
      for (const box of boxes) {
        if (!box) throw new Error('a crumb has no place in the header')
        expect(box.width).toBeGreaterThan(0)
        expect(box.x).toBeGreaterThanOrEqual(last - 1)
        last = box.x + box.width
      }
      expect(last).toBeLessThanOrEqual(width)
    }
    let plan = ''
    let measure = ''
    await step(
      "8. A sub-agent's header says project, parent and this chat.",
      async () => {
        const { project } = (await stack.invoke('harness::projects::create', {
          name: SHOP,
          color: 'teal',
          folders: [shop],
        })) as { project: { id: string } }
        plan = await newChat('plan', PLAN)
        await stack.invoke('harness::projects::assign', {
          project: project.id,
          session_ids: [plan],
        })
        await tell(plan, 'Have the window measured.', shop)
        measure = (await childNamed(plan, CHILD)).session_id
        await open(page, measure)
        const nav = crumbs(page, measure)
        await expect(nav.locator('[data-project-crumb]')).toContainText(SHOP)
        await expect(parentCrumb(page, measure)).toHaveAttribute(
          'aria-label',
          `Open parent chat: ${PLAN}`,
        )
        await expect(parentCrumb(page, measure)).toContainText(PLAN)
        await expect(nav.locator('[data-chat-title]')).toContainText(CHILD)
        for (const [size, name] of [
          [WIDE, 'wide'],
          [PHONE, 'phone'],
        ] as const) {
          await resize(page, size)
          for (const colorScheme of ['dark', 'light'] as const) {
            await scheme(page, colorScheme)
            await expect(parentCrumb(page, measure)).toBeVisible()
            await inOrder(page, measure)
            await fits(page)
            await shot(page, `08-header-${name}-${colorScheme}`)
          }
        }
      },
    )
    await step('9. A plain chat has no parent there.', async () => {
      await open(page, plan)
      const nav = crumbs(page, plan)
      await expect(nav.locator('[data-chat-title]')).toContainText(PLAN)
      await expect(nav.locator('[data-project-crumb]')).toContainText(SHOP)
      await expect(parentCrumb(page, plan)).toHaveCount(0)
      await shot(page, '09-plain-wide')
      await resize(page, PHONE)
      await expect(nav.locator('[data-chat-title]')).toBeVisible()
      await expect(parentCrumb(page, plan)).toHaveCount(0)
      await fits(page)
      await shot(page, '09-plain-phone')
    })
    await step('10. A click on the parent opens it.', async () => {
      // The phone first: the click opens a second pane, and a phone shows one.
      await open(page, measure)
      await resize(page, PHONE)
      await expect(chat(page, plan)).toHaveCount(0)
      await parentCrumb(page, measure).click()
      // A phone keeps its panes side by side and scrolls to one of them.
      await expect(chat(page, plan)).toBeInViewport({ ratio: 0.9 })
      await expect(
        crumbs(page, plan).locator('[data-chat-title]'),
      ).toContainText(PLAN)
      await shot(page, '10-parent-opened-phone')
      await resize(page, WIDE)

      // Another pair, whose parent no pane has shown yet.
      const DOOR = 'Paint the door'
      replies.set('Have a colour found', {
        said: 'Somebody looks for one.',
        spawns: [{ name: 'Find a colour', task: 'Which green is it?' }],
      })
      replies.set('Which green is it?', { said: 'I compare.', hold: 'colour' })
      const door = await newChat('door', DOOR)
      await tell(door, 'Have a colour found.')
      const { session_id: colour } = await childNamed(door, 'Find a colour')
      await open(page, colour)
      await expect(chat(page, door)).toHaveCount(0)
      await parentCrumb(page, colour).click()
      await expect(chat(page, door)).toBeVisible()
      await expect(
        crumbs(page, door).locator('[data-chat-title]'),
      ).toContainText(DOOR)
      await shot(page, '10-parent-opened-wide')
    })

    // ── The fifth part, once its last commit is in ──────────────────────────
    if (FIFTH) {
      await step("11. A sub-agent's chat says where to write.", async () => {
        const parent = await newChat('login', 'Fix the login form')
        // The chat of a sub-agent that an agent's own program started.
        const child = `${parent}-reader`
        await stack.invoke('session::ensure', {
          session_id: child,
          title: 'Read the form',
          harness: 'iii',
          metadata: {
            surface: 'console',
            read_only: true,
            parent_session_id: parent,
            spawned_by: 'agent',
            depth: 1,
            subagent_display: { name: 'Read the form' },
          },
        })
        await open(page, child)
        await expect(
          chat(page, child).getByText("This is a sub-agent's chat. Write to"),
        ).toContainText('Fix the login form')
        await shot(page, '11-where-to-write')
      })
    } else say('step 11 waits for the fifth part')

    say('failed steps', failed)
    say('the harness did not hear of a new agent after', deaf)
    expect(failed).toEqual([])
    expect(deaf).toEqual([])
    say('ALL STEPS DONE')
  } catch (error) {
    await shot(page, 'failed').catch(() => undefined)
    throw error
  } finally {
    held.clear()
    for (const child of processes) child.kill('SIGTERM')
    await modelWorker.shutdown().catch(() => undefined)
  }
})
