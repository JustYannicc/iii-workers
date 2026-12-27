import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import type { Locator } from '@playwright/test'
import { registerWorker } from 'iii-browser-sdk'
import { expect, type HarnessStack, test } from './harness-stack'
import { PICS, prepare } from './zz-kit'

/**
 * The servers of a chat, with the real `ide` worker and the real harness.
 *
 * The model is scripted (`chat_servers.rs`), everything after it is real: iii's
 * own agent calls `shell::exec_bg` four times, the harness names its chat on
 * the call, the worker hands the chat to the command, the command listens, and
 * the worker finds it again among the machine's ports.
 */
test.use({
  scenario: 'try-servers',
  viewport: { width: 1440, height: 900 },
  colorScheme: 'light',
  actionTimeout: 15_000,
})
test.setTimeout(420_000)
/** `scenario_timeout_ms` in `chat_servers.rs`. */
const LIVES = 180

const DIR = '/tmp/try-servers'
/** The printer ends by itself once this file is there. */
const JAM = `${DIR}/jam`
/** The till starts one more server once this file is there. */
const EXTRA = `${DIR}/extra`

interface Program {
  file: string
  port: number
}
const TILL = { file: 'till.py', port: 5173 }
const PRINTER = { file: 'printer.py', port: 5174 }
// The same program twice, started one right after the other in one folder.
const TWIN = { file: 'twin.py', port: 5177 }
const OTHER_TWIN = { file: 'twin.py', port: 5178 }
/** What the agent starts, sorted by port. */
const STARTED = [TILL, PRINTER, TWIN, OTHER_TWIN]
/** Started by the till, so it is the chat's as well. */
const LATE = { file: 'extra.py', port: 5176 }
/** Nobody's chat started this one. */
const STRAY = { file: 'stray.py', port: 5199 }

const ports = (programs: Program[]) => programs.map(({ port }) => port)
const named = ({ file, port }: Program) => `${file} on ${port}`

/** A page on the port it is given. */
const PROGRAM = `
import http.server, os, subprocess, sys, threading, time

name = os.path.basename(sys.argv[0])[:-3]
port = int(sys.argv[1])

class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = ('<!doctype html><title>%s</title><h1>The %s is open</h1>' % (name, name)).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

# The printer listens to the whole network.
host = '0.0.0.0' if name == 'printer' else '127.0.0.1'
server = http.server.ThreadingHTTPServer((host, port), Page)
threading.Thread(target=server.serve_forever, daemon=True).start()
print(name, 'is ready', flush=True)
extra = None
while not (name == 'printer' and os.path.exists('${JAM}')):
    if name == 'till' and extra is None and os.path.exists('${EXTRA}'):
        extra = subprocess.Popen([sys.executable, '${DIR}/${LATE.file}', '${LATE.port}'], start_new_session=True)
    time.sleep(0.2)
print('paper jam in tray 2', flush=True)
print('the printer gives up', flush=True)
sys.exit(3)
`

const listens = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const end = (is: boolean) => {
      socket.destroy()
      resolve(is)
    }
    socket.setTimeout(2_000, () => end(false))
    socket.once('connect', () => end(true))
    socket.once('error', () => end(false))
  })
/** The ports of the agent's servers that answer. */
const running = async () => {
  const open: number[] = []
  for (const { port } of STARTED) if (await listens(port)) open.push(port)
  return open
}
/** Whatever a test left running; only programs in our own folder. */
const clear = () => {
  try {
    execFileSync('pkill', ['-f', `python3[^ ]* ${DIR}/`])
  } catch {
    // There was none.
  }
}

/** The fold with everything on the machine that isn't this chat's. */
const moreOf = (servers: Locator) =>
  servers.getByRole('button', { name: /^More on this machine · \d+$/ })

interface Server {
  port: number
  folder?: string
  session_id?: string
  [field: string]: unknown
}

interface Kit extends Omit<ReturnType<typeof prepare>, 'stop'> {
  servers: () => Locator
  /** The row of one that listens. */
  server: (program: Program) => Locator
  /** Its button on the row, which shows under the pointer. */
  stop: (program: Program) => Promise<void>
  /** The worker's own list. */
  list: () => Promise<Server[]>
  title: string
  stack: HarnessStack
}

function serversTest(
  name: string,
  title: string,
  steps: (kit: Kit) => Promise<void>,
) {
  test(title, async ({ page, stack }) => {
    clear()
    rmSync(DIR, { recursive: true, force: true })
    mkdirSync(DIR, { recursive: true })
    for (const { file } of [...STARTED, LATE, STRAY])
      writeFileSync(`${DIR}/${file}`, PROGRAM)
    const kit = prepare(name, page, stack, {
      lives: LIVES,
      pullRequests: false,
    })
    const servers = () =>
      kit.pane().getByRole('region', { name: 'Servers', exact: true })
    const server = (program: Program) =>
      servers().getByRole('button', {
        name: `Open ${named(program)}`,
        exact: true,
      })
    const stop = async (program: Program) => {
      await server(program).hover()
      await servers()
        .getByRole('button', { name: `Stop ${named(program)}`, exact: true })
        .click()
    }
    const list = async () => {
      const answer = await kit.call('shell::servers::list', { all: true })
      return (answer.servers ?? []) as Server[]
    }
    try {
      expect(await running(), 'a port is taken before the test').toEqual([])
      await kit.setUp()
      await expect.poll(running, { timeout: 20_000 }).toEqual(ports(STARTED))
      await steps({
        ...kit,
        servers,
        server,
        stop,
        list,
        title: stack.ready.session.title,
        stack,
      })
      await kit.finish()
    } catch (error) {
      kit.say(
        'listed',
        await kit.call('shell::servers::list', { all: true }),
        'jobs',
        await kit.call('shell::list', {}),
      )
      await page
        .screenshot({ path: `${PICS}/failed-${name}.png` })
        .catch(() => undefined)
      throw error
    } finally {
      kit.stop()
      clear()
    }
  })
}

serversTest(
  'servers',
  'the servers of a chat, one by one (30 to 35)',
  async ({
    step,
    inBoth,
    servers,
    server,
    stop,
    list,
    pane,
    question,
    inQuestion,
    say,
    session_id,
    stack,
    on,
  }) => {
    await step(
      '30. The servers the agent started stand in its chat, each with its port.',
      async () => {
        const listed = await list()
        say('listed', listed)
        // The worker itself says whose they are; nothing here told it.
        for (const { file, port } of STARTED)
          expect(listed.find((one) => one.port === port)).toMatchObject({
            name: file,
            session_id,
            from: 'agent',
            can_stop: true,
          })
        for (const program of STARTED)
          await expect(server(program), named(program)).toBeVisible({
            timeout: 20_000,
          })
        await expect(server(TILL)).toContainText('Agent')
        await expect(server(TILL)).not.toContainText('network')
        await expect(server(PRINTER)).toContainText(
          'reachable from the network',
        )
        await expect(
          pane().getByRole('alert').filter({ hasText: /\S/ }),
        ).toHaveCount(0)
        await servers().scrollIntoViewIfNeeded()
        await on.mouse.move(5, 5)
        await inBoth('30-servers')
        await server(TILL).hover()
        await on.waitForTimeout(400)
        await inBoth('30-servers-hover')
      },
    )

    await step(
      "31. Without iii's browser a click opens the page in the person's own.",
      async () => {
        const [opened] = await Promise.all([
          on.context().waitForEvent('page', { timeout: 15_000 }),
          server(TILL).click(),
        ])
        try {
          await expect(
            opened.getByRole('heading', { name: 'The till is open' }),
          ).toBeVisible()
          expect(new URL(opened.url()).port).toBe(String(TILL.port))
        } finally {
          await opened.close()
        }
      },
    )

    let stray: ChildProcess | undefined
    await step(
      '32. One that no chat started is below the fold, and stops only after a question.',
      async () => {
        stray = spawn('python3', [`${DIR}/${STRAY.file}`, `${STRAY.port}`], {
          cwd: DIR,
          // A group of its own, as a program from somebody's terminal has.
          detached: true,
          stdio: 'ignore',
          env: { PATH: process.env.PATH },
        })
        const answers = () => listens(STRAY.port)
        await expect.poll(answers, { timeout: 10_000 }).toBe(true)
        const fold = moreOf(servers())
        await expect(fold).toBeVisible({ timeout: 20_000 })
        await expect(server(STRAY)).toHaveCount(0)
        await fold.click()
        await expect(server(STRAY)).toBeVisible({ timeout: 20_000 })
        await server(STRAY).scrollIntoViewIfNeeded()
        await inBoth('32-more')
        await stop(STRAY)
        await expect(question()).toContainText(`Stop ${named(STRAY)}?`)
        await expect(question()).toContainText(DIR)
        await expect(question()).toContainText("wasn't started from a chat")
        await inBoth('32-asks')
        await inQuestion('Cancel').click()
        await expect(question()).toHaveCount(0)
        await on.waitForTimeout(1_000)
        expect(await answers()).toBe(true)
        await stop(STRAY)
        await inQuestion('Stop').click()
        await expect(question()).toHaveCount(0, { timeout: 20_000 })
        await expect.poll(answers, { timeout: 15_000 }).toBe(false)
        await expect(server(STRAY)).toHaveCount(0, { timeout: 20_000 })
        // The others were not meant.
        expect(await running()).toEqual(ports(STARTED))
      },
    )
    stray?.kill('SIGKILL')

    await step(
      '33. Stop ends one of the chat at once and its row goes; its twin runs on.',
      async () => {
        await stop(TWIN)
        await expect(question()).toHaveCount(0)
        await expect
          .poll(running, { timeout: 15_000 })
          .toEqual(ports([TILL, PRINTER, OTHER_TWIN]))
        await expect(server(TWIN)).toHaveCount(0, { timeout: 20_000 })
        await expect(server(OTHER_TWIN)).toBeVisible()
        // The person did that: nobody has to be told that it ended.
        await on.waitForTimeout(4_000)
        await expect(servers().getByText(/stopped by itself/)).toHaveCount(0)
        await expect(servers().getByRole('alert')).toHaveCount(0)
        expect(await running()).toEqual(ports([TILL, PRINTER, OTHER_TWIN]))
      },
    )

    await step(
      '34. One that ends by itself stays, with its last lines, until it is closed.',
      async () => {
        writeFileSync(JAM, '')
        await expect
          .poll(() => listens(PRINTER.port), { timeout: 10_000 })
          .toBe(false)
        const ended = servers()
          .getByRole('button')
          .filter({ hasText: /printer\.py[\s\S]*stopped by itself, \d/ })
        await expect(ended).toBeVisible({ timeout: 30_000 })
        await expect(server(PRINTER)).toHaveCount(0)
        await ended.click()
        await expect(servers().getByText('paper jam in tray 2')).toBeVisible()
        await expect(servers().getByText('the printer gives up')).toBeVisible()
        await servers().scrollIntoViewIfNeeded()
        await inBoth('34-ended')
        await ended.hover()
        await servers()
          .getByRole('button', {
            name: `Dismiss ${named(PRINTER)}`,
            exact: true,
          })
          .click()
        await expect(ended).toHaveCount(0)
      },
    )

    // Last: the panel it asks for isn't in this stack, and could take the room.
    const sdk = registerWorker(stack.ready.engine_url)
    const asked: unknown[] = []
    try {
      await step(
        "35. Where iii's browser is there, a click asks it for the page; Ctrl still opens the person's own.",
        async () => {
          // Only what is asked is looked at: this one opens nothing.
          sdk.registerFunction(
            'browser::sessions::start',
            async (payload: unknown) => {
              asked.push(payload)
              return { session_id: 'stand-in' }
            },
          )
          await expect(server(TILL)).toHaveAttribute(
            'title',
            /^Open in iii's browser, beside the chat\. Ctrl-click/,
            { timeout: 30_000 },
          )
          const [opened] = await Promise.all([
            on.context().waitForEvent('page', { timeout: 15_000 }),
            server(TILL).click({ modifiers: ['Control'] }),
          ])
          await opened.close()
          expect(asked).toEqual([])
          await server(TILL).click()
          await expect.poll(() => asked.length, { timeout: 15_000 }).toBe(1)
          say('asked of the browser', asked)
          expect(asked[0]).toMatchObject({
            url: `http://localhost:${TILL.port}`,
            preview: false,
          })
        },
      )
    } finally {
      await sdk.shutdown().catch(() => undefined)
    }
  },
)

const OTHER = 'The other chat'
/** A second chat, on the screen with its panel. */
async function openOther({ call, say, on, session_id, openPane }: Kit) {
  const id = `${session_id}-other`
  say(
    'another chat',
    await call('session::ensure', {
      session_id: id,
      title: OTHER,
      metadata: {
        surface: 'console',
        model: 'scripted::fixture-model',
        title_manual: true,
      },
    }),
  )
  // An empty chat has no panel.
  await call('session::append', {
    session_id: id,
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'What else runs here?' }],
      timestamp: Date.now(),
    },
  })
  const row = on.getByRole('button', { name: `open ${OTHER}`, exact: true })
  await row
    .getByText(OTHER, { exact: true })
    .click({ position: { x: 4, y: 4 }, timeout: 20_000 })
  await expect(on.locator(`[data-chat-session-id="${id}"]`)).toBeVisible({
    timeout: 20_000,
  })
  await openPane()
}

/** Stops `program` from a chat that isn't its own: never without a question,
 * which names the program, its folder and the chat it comes from. */
async function stopFromOutside(kit: Kit, program: Program, chat: RegExp) {
  const { inBoth, servers, server, stop, list, question, inQuestion, on } = kit
  const folder = (await list()).find(
    ({ port }) => port === program.port,
  )?.folder
  expect(folder).toBeTruthy()
  await expect(moreOf(servers())).toBeVisible({ timeout: 30_000 })
  if (!(await server(program).count())) await moreOf(servers()).click()
  await expect(server(program)).toBeVisible({ timeout: 20_000 })
  await expect(server(program)).toContainText(chat)
  await on.mouse.move(5, 5)
  await inBoth(`${program.file}-outside`)
  await stop(program)
  await expect(question()).toContainText(`Stop ${named(program)}?`)
  await expect(question()).toContainText(folder as string)
  await expect(question()).toContainText(chat)
  await inBoth(`${program.file}-outside-asks`)
  const before = await running()
  await inQuestion('Cancel').click()
  await expect(question()).toHaveCount(0)
  await on.waitForTimeout(1_500)
  expect(await running()).toEqual(before)
  await stop(program)
  await inQuestion('Stop').click()
  await expect(question()).toHaveCount(0, { timeout: 20_000 })
  await expect
    .poll(running, { timeout: 15_000 })
    .toEqual(before.filter((port) => port !== program.port))
}

serversTest('other', "another chat's servers (36)", async (kit) => {
  await kit.step(
    "36. From another chat this one's servers are below the fold, and stop only after a question.",
    async () => {
      await openOther(kit)
      await expect(kit.server(TILL)).toHaveCount(0)
      const title = kit.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      await stopFromOutside(kit, TILL, new RegExp(title))
    },
  )
})

/** A choice in the menu of the chat's row in the list. */
async function choose({ on, title }: Kit, entry: string) {
  await on.getByRole('button', { name: `open ${title}`, exact: true }).hover()
  await on
    .getByRole('button', { name: `more actions for ${title}`, exact: true })
    .first()
    .click()
  await on
    .locator('[role="menu"][data-open]')
    .getByRole('menuitem', { name: entry, exact: true })
    .click()
}
const ALL = STARTED.map(named)
const RUN_ON = `${STARTED.length} servers still run`

serversTest(
  'archive',
  'archiving a chat whose servers run (40)',
  async (kit) => {
    const { step, inBoth, on } = kit
    await step(
      '40. Archiving says which servers go on, and Stop there ends them.',
      async () => {
        await choose(kit, 'Archive')
        const told = on.getByRole('status').filter({ hasText: RUN_ON })
        await expect(told).toBeVisible({ timeout: 20_000 })
        for (const one of ALL) await expect(told).toContainText(one)
        await expect(told).toContainText('archived')
        await inBoth('40-archived')
        expect(await running()).toEqual(ports(STARTED))
        await told.getByRole('button', { name: 'Stop', exact: true }).click()
        await expect.poll(running, { timeout: 30_000 }).toEqual([])
        await expect(
          on.getByText(/servers? still runs?/).filter({ visible: true }),
        ).toHaveCount(0, { timeout: 15_000 })
      },
    )
  },
)

/** The question before a delete, with what it says of the servers. */
async function askToDelete(kit: Kit) {
  await choose(kit, 'Delete')
  const { question } = kit
  await expect(question()).toContainText(RUN_ON, { timeout: 20_000 })
  for (const one of ALL) await expect(question()).toContainText(one)
  const tick = question().getByRole('checkbox', { name: 'Stop them too' })
  await expect(tick).toBeChecked()
  return tick
}
const confirmDelete = async ({ question }: Kit) => {
  await question()
    .getByRole('button', { name: /^(Delete|Stop and delete)$/ })
    .click()
  await expect(question()).toHaveCount(0, { timeout: 40_000 })
}

serversTest('delete', 'deleting a chat whose servers run (41)', async (kit) => {
  const { step, inBoth, list, question, say, session_id, on } = kit
  await step(
    '41. Deleting stops the servers its question named, and no other.',
    async () => {
      await askToDelete(kit)
      await inBoth('41-asks')
      // One more of this chat's, started while the question is open.
      writeFileSync(EXTRA, '')
      const late = async () =>
        (await list()).find(({ port }) => port === LATE.port)?.session_id
      await expect.poll(late, { timeout: 15_000 }).toBe(session_id)
      await on.waitForTimeout(1_500)
      const saidOfIt = (await question().innerText()).includes(named(LATE))
      say('the question names the late one', saidOfIt)
      expect(await running()).toEqual(ports(STARTED))
      await confirmDelete(kit)
      await expect.poll(running, { timeout: 30_000 }).toEqual([])
      await on.waitForTimeout(3_000)
      expect(await listens(LATE.port)).toBe(!saidOfIt)
      await inBoth('41-deleted')
    },
  )
})

serversTest(
  'keep',
  'deleting a chat, and its servers go on (42, 43)',
  async (kit) => {
    const { step, inBoth, on } = kit
    await step(
      '42. With the tick taken away they go on after the chat is gone.',
      async () => {
        const tick = await askToDelete(kit)
        await tick.click()
        await expect(tick).not.toBeChecked()
        await inBoth('42-asks')
        await confirmDelete(kit)
        // Long enough for anything that ends them behind the console's back.
        await on.waitForTimeout(8_000)
        expect(await running()).toEqual(ports(STARTED))
      },
    )
    await step(
      '43. They can still be found and stopped, from another chat and after a question.',
      async () => {
        await openOther(kit)
        await stopFromOutside(kit, PRINTER, /deleted chat/)
      },
      // The chat is gone, and an empty one has no panel.
      { panel: false },
    )
  },
)

/**
 * The eye. The `github` worker needs a public address for its watches, so its
 * three functions are stand-ins here. The observer is a real one: the harness
 * keeps it for the chat, and the panel finds the watch through it.
 */
serversTest('eye', 'a watched pull request (50 to 52)', async (kit) => {
  const { step, inBoth, row, menu, menuOf, say, call, session_id, stack, on } =
    kit
  const sdk = registerWorker(stack.ready.engine_url)
  const called: string[] = []
  // As the real worker: what was ended stays ended.
  let ended = false
  const answer = (over: Record<string, unknown> = {}) => ({
    watch_id: 'w1',
    repo: 'acme/shop',
    number: 21,
    status: 'active',
    snapshot: {},
    ...over,
  })
  try {
    sdk.registerFunction(
      'github::pr::on-event',
      async (event: unknown) => event,
      {
        args_format: {
          type: 'object',
          properties: { watch_id: { type: 'string' } },
        },
      },
    )
    sdk.registerFunction('github::pr::watch', async () => answer())
    sdk.registerFunction('github::pr::watch-status', async () => {
      called.push('watch-status')
      return ended
        ? answer({ status: 'stopped', stopped_because: 'unwatched' })
        : answer()
    })
    sdk.registerFunction('github::pr::unwatch', async () => {
      called.push('unwatch')
      ended = true
      return answer({ status: 'stopped', stopped_because: 'unwatched' })
    })
    const eye = () =>
      row(21).getByRole('button', { name: 'Stop watching #21', exact: true })

    await step(
      '50. A watched pull request has an eye, in sight without the pointer; a click ends the watch.',
      async () => {
        await expect(row(21)).toBeVisible({ timeout: 30_000 })
        await on.waitForTimeout(3_000)
        const observed = await call('harness::observe', {
          session_id,
          function_id: 'github::pr::on-event',
          args: { watch_id: 'w1' },
          once: false,
          action: 'Something happened to #21',
          lifecycle: { expires_in_ms: 600_000 },
        })
        say('observed', observed)
        expect(observed.error).toBeUndefined()
        await expect(eye()).toHaveCount(1, { timeout: 30_000 })
        await on.mouse.move(5, 5)
        await on.waitForTimeout(500)
        const seen = await eye().evaluate((el) => {
          let opacity = 1
          for (let at: Element | null = el; at; at = at.parentElement)
            opacity *= Number(getComputedStyle(at).opacity)
          const box = el.getBoundingClientRect()
          const top = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          )
          return { opacity, onTop: el.contains(top), width: box.width }
        })
        say('the eye at rest', seen)
        await inBoth('50-eye-at-rest')
        expect(seen.opacity).toBeGreaterThan(0.95)
        expect(seen.onTop).toBe(true)
        expect(seen.width).toBeGreaterThan(10)
        await eye().click()
        await expect
          .poll(() => called, { timeout: 15_000 })
          .toContain('unwatch')
        await expect(eye()).toHaveCount(0, { timeout: 20_000 })
        // It is read again after that, and still stays away.
        await on.waitForTimeout(5_000)
        await expect(eye()).toHaveCount(0)
      },
    )

    await step(
      '51. "Watch for changes" writes the request into the composer, and sends nothing.',
      async () => {
        await menuOf(21)
        await menu()
          .getByRole('menuitem', { name: 'Watch for changes', exact: true })
          .click()
        const composer = on.getByRole('textbox', {
          name: 'message composer',
          exact: true,
        })
        await expect(composer).toContainText('Watch', { timeout: 20_000 })
        await expect(composer).toContainText('acme/shop/pull/21')
        await expect(composer).toContainText('github::pr::watch')
        await expect(composer).not.toContainText('Babysit')
        await inBoth('51-watch')
      },
    )

    await step(
      '52. Without an observer there is no eye, also while the watch goes on.',
      async () => {
        ended = false
        const observed = await call('harness::observe', {
          session_id,
          function_id: 'github::pr::on-event',
          args: { watch_id: 'w1' },
          once: false,
          action: 'Something else happened to #21',
          lifecycle: { expires_in_ms: 600_000 },
        })
        say('observed', observed)
        await expect(eye()).toHaveCount(1, { timeout: 30_000 })
        const before = called.filter((one) => one === 'unwatch').length
        say(
          'removed',
          await call('harness::observers::dispose', {
            session_id,
            observer_id: observed.observer_id,
          }),
        )
        await expect(eye()).toHaveCount(0, { timeout: 20_000 })
        await on.waitForTimeout(3_000)
        await expect(eye()).toHaveCount(0)
        expect(called.filter((one) => one === 'unwatch')).toHaveLength(before)
        await inBoth('52-no-observer')
      },
    )
  } finally {
    await sdk.shutdown().catch(() => undefined)
  }
})
