import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import type { Browser, Locator, Page } from '@playwright/test'
import { sureLabel } from '../src/lib/merge-button'
import { expect, type HarnessStack, openSession, test } from './harness-stack'

test.use({
  scenario: 'streamed-text',
  viewport: { width: 1440, height: 900 },
  colorScheme: 'light',
  // Without it one click that can't happen eats the whole run.
  actionTimeout: 15_000,
})
// The time a stack takes to start, to live and to end; not the time for steps.
test.setTimeout(240_000)

/**
 * The stack ends itself this many seconds after it is ready, whatever still
 * runs, and the page then says "engine lost" over everything. It is built into
 * the binary (`scenario_ms` of `streamed-text`), nothing here can change it.
 *
 * The setup takes about 18 of them. So a test has about 30 for its steps, and
 * should be done at about 48. Each test says above it what it needs; each step
 * says in the log at which second it was done. One more step that doesn't fit
 * goes into a test of its own.
 */
const STACK_LIVES = 60

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const SHOP = 'https://github.com/acme/shop'
const NO_HEAD = 'c0ffee0000000000000000000000000000000000'

interface Pull {
  number: number
  title: string
  state: string
  headRefOid: string
  baseRefName: string
  mergeStateStatus: string
  isDraft: boolean
  autoMergeRequest: unknown
  checks: { name: string; bucket: string; link: string }[]
  [field: string]: unknown
}

const check = (name: string, bucket = 'pass') => ({
  name,
  bucket,
  link: `${SHOP}/actions/runs/7/job/70`,
})
const pull = (number: number, title: string, extra: Partial<Pull>): Pull => ({
  number,
  title,
  url: `${SHOP}/pull/${number}`,
  state: 'OPEN',
  isDraft: false,
  headRefName: `branch-${number}`,
  headRefOid: `${number}`.repeat(20),
  baseRefName: 'main',
  isCrossRepository: false,
  headRepositoryOwner: { login: 'acme' },
  additions: 42,
  deletions: 7,
  autoMergeRequest: null,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED',
  reviews: [],
  checks: [check('test'), check('lint'), check('build')],
  ...extra,
})

/**
 * A chat with a folder, a made-up GitHub in its starting state, and the panel
 * open beside it: all of it anew for each test.
 */
function prepare(
  name: string,
  on: Page,
  stack: HarnessStack,
  phone: boolean,
  start: Record<number, Partial<Pull>>,
) {
  const born = Date.now()
  /** Seconds since the stack was ready. */
  const age = () => Math.round((Date.now() - born) / 1_000)
  mkdirSync(PICS, { recursive: true })
  const dir = mkdtempSync('/tmp/panel-')
  const log = (what: string) =>
    openSync(path.join(PICS, `${what}-${name}.log`), 'a')
  const say = (...words: unknown[]) =>
    console.log(
      'TRY',
      ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))),
    )

  // A checkout, and a `gh` that is only a program beside a file.
  const shop = path.join(dir, 'shop')
  const bin = path.join(dir, 'bin')
  mkdirSync(shop)
  mkdirSync(bin)
  copyFileSync(
    path.join(import.meta.dirname, 'made-up-gh.py'),
    path.join(bin, 'gh'),
  )
  chmodSync(path.join(bin, 'gh'), 0o755)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args],
      { cwd: shop, encoding: 'utf8' },
    ).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(path.join(shop, 'till.txt'), 'one\n')
  git('add', '.')
  git('commit', '-q', '-m', 'Begin')
  git('switch', '-q', '-c', 'panel-totals')
  git('commit', '-q', '--allow-empty', '-m', 'Show totals in the till')
  git('remote', 'add', 'origin', 'git@github.com:acme/shop.git')
  writeFileSync(path.join(shop, 'till.txt'), 'one\ntwo\n')

  const day = path.join(dir, 'day.json')
  const ghLog = path.join(PICS, `gh-calls-${name}.log`)
  const pulls = [
    pull(21, 'Show totals in the till', {
      headRefName: 'panel-totals',
      headRefOid: git('rev-parse', 'HEAD'),
    }),
    pull(22, 'Round prices the same way everywhere in the shop', {
      mergeable: 'CONFLICTING',
      mergeStateStatus: 'DIRTY',
    }),
    pull(23, 'Try a new receipt', {
      isDraft: true,
      mergeStateStatus: 'DRAFT',
    }),
    pull(24, 'Retry the card reader', {
      mergeStateStatus: 'UNSTABLE',
      checks: [check('test'), check('lint', 'fail'), check('build')],
    }),
    pull(25, 'Ask for a second pair of eyes', {
      mergeStateStatus: 'BLOCKED',
      reviewDecision: 'REVIEW_REQUIRED',
    }),
    pull(26, 'Totals per day', { baseRefName: 'panel-totals' }),
    // Not linked, only named in the chat: the list leaves it out.
    pull(28, 'Sort the receipts', {
      mergeStateStatus: 'BLOCKED',
      reviewDecision: 'REVIEW_REQUIRED',
    }),
    pull(27, 'Still being checked', {
      mergeStateStatus: 'UNSTABLE',
      checks: [check('test'), check('build', 'pending')],
    }),
  ]
  const write = (state: Record<string, Pull>) => {
    writeFileSync(`${day}.mine`, JSON.stringify(state))
    renameSync(`${day}.mine`, day)
  }
  const read = (number: number): Pull =>
    JSON.parse(readFileSync(day, 'utf8'))[number]
  const change = (number: number, over: Partial<Pull>) => {
    const state = JSON.parse(readFileSync(day, 'utf8'))
    Object.assign(state[number], over)
    write(state)
  }
  /** From now on the made-up GitHub answers nothing, or answers again. */
  const down = (is: boolean) =>
    is ? writeFileSync(`${day}.down`, '') : rmSync(`${day}.down`)
  write(
    Object.fromEntries(
      pulls.map((p) => [p.number, { ...p, ...start[p.number] }]),
    ),
  )
  writeFileSync(ghLog, '')
  const calls = (): string[] =>
    readFileSync(ghLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as string[]).join(' '))
  /** What changed something at the made-up GitHub, reads left out. */
  const wrote = () => calls().filter((call) => /^pr (merge|ready)/.test(call))

  const child = spawn(
    path.join(BIN, 'ide'),
    [
      '--config',
      path.join(REPO, 'ide/config.yaml'),
      '--url',
      stack.ready.engine_url,
    ],
    {
      cwd: dir,
      stdio: ['ignore', log('ide'), log('ide')],
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        TRY_GH_DAY: day,
        TRY_GH_LOG: ghLog,
        // Neither git nor gh gets out, whatever is clicked.
        GIT_SSH_COMMAND: 'false',
        GIT_TERMINAL_PROMPT: '0',
        GH_TOKEN: '',
        GITHUB_TOKEN: '',
      },
    },
  )

  const session_id = stack.ready.session.id
  const call = async (id: string, payload: Record<string, unknown>) => {
    try {
      return (await stack.invoke(id, payload)) as Record<string, unknown>
    } catch (error) {
      return {
        error: String(
          (error as { message?: string }).message ?? JSON.stringify(error),
        ),
      }
    }
  }

  const problems: string[] = []
  on.on('pageerror', (error) => problems.push(error.message.slice(0, 300)))
  on.on('console', (message) => {
    if (message.type() === 'error')
      say('console error', message.text().slice(0, 300))
  })

  const failed: string[] = []
  // Each stands on its own, so that one run shows everything that is wrong.
  const step = async (name: string, run: () => Promise<void>) => {
    if (age() > STACK_LIVES - 3) {
      // Not tried is not fine: it counts as failed, and says why.
      failed.push(`${name} (NOT TRIED)`)
      say('NOT TRIED', name, `the stack is ${age()} of ${STACK_LIVES} s old`)
      return
    }
    try {
      await open()
      await run()
      say('OK', name, `at ${age()} s`)
    } catch (error) {
      failed.push(name)
      const ended = age() >= STACK_LIVES ? 'THE STACK HAS ENDED ITSELF.' : ''
      say(
        'FAILED',
        name,
        `at ${age()} s`,
        ended,
        String((error as Error).message).slice(0, 1_200),
      )
      await on
        .screenshot({ path: `${PICS}/failed-${name.split('.')[0]}.png` })
        .catch(() => undefined)
    }
    // Nothing of one step stands in the way of the next.
    for (const left of ['[role="menu"]', '[role="alertdialog"]'])
      if (await on.locator(left).count())
        await on.keyboard.press('Escape').catch(() => undefined)
    await on.waitForTimeout(400)
  }
  const inBoth = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await on.emulateMedia({ colorScheme })
      await expect(on.locator('html')).toHaveAttribute(
        'data-theme',
        colorScheme,
      )
      await on.waitForTimeout(350)
      await on.screenshot({ path: `${PICS}/${name}-${colorScheme}.png` })
    }
    await on.emulateMedia({ colorScheme: 'light' })
  }
  const pane = (): Locator =>
    phone
      ? on.locator('[data-side-panel-drawer]')
      : on.locator('aside[aria-label="Context pane"]')
  const section = () =>
    pane().getByRole('region', {
      name: 'Pull requests and issues',
      exact: true,
    })
  const open = async () => {
    const button = on.locator('[data-context-pane-button]')
    if (phone) {
      if (!(await pane().isVisible())) await button.click()
    } else if (
      (await button.getAttribute('aria-label')) !== 'Hide context pane'
    )
      await button.click()
    await expect(section()).toBeVisible({ timeout: 30_000 })
    // Past the first three; #22 is the last of the open ones.
    await expect(async () => {
      const more = section().getByRole('button', { name: /^Show \d+ more$/ })
      if (await more.count()) await more.first().click({ timeout: 2_000 })
      await expect(row(22)).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 40_000 })
  }
  /** The panel reads its pull requests again, as when the window gets the focus. */
  const reread = async () => {
    await on.evaluate(() => window.dispatchEvent(new Event('focus')))
    await on.waitForTimeout(1_500)
  }
  const row = (number: number) =>
    section()
      .locator('.iii-ui-tree-item')
      .filter({
        has: on.getByRole('button', {
          name: `Actions for acme/shop#${number}`,
          exact: true,
        }),
      })
  const act = (word: string, number: number) =>
    section().getByRole('button', { name: `${word} #${number}`, exact: true })
  const menuOf = async (number: number) => {
    await row(number).hover()
    await section()
      .getByRole('button', {
        name: `Actions for acme/shop#${number}`,
        exact: true,
      })
      .click()
    await expect(on.getByRole('menu')).toBeVisible()
  }
  const whenReady = () =>
    on.getByRole('menuitemcheckbox', { name: 'Merge when ready', exact: true })
  /** What the item asks, in the console's own words. */
  const asked = (does: 'merge' | 'turn-on-auto-merge', number: number) =>
    sureLabel(does, {
      commit: read(number).headRefOid,
      base: 'main',
      method: 'squash',
      provider: 'github',
    })
  /** The same item after the first click: its name is the question then. */
  const armed = () =>
    on.getByRole('menuitemcheckbox', {
      name: asked('turn-on-auto-merge', 25),
      exact: true,
    })
  /** A second click counts half a second after the first, not sooner. */
  const readIt = () => on.waitForTimeout(700)
  const menuButton = (number: number) =>
    `button Actions for acme/shop#${number}`
  const question = () => on.getByRole('alertdialog')
  const inQuestion = (name: string | RegExp) =>
    question().getByRole('button', { name, exact: true })
  const cancel = async () => {
    // With an error in sight it is called "Close", as the cross in the corner is.
    await question()
      .getByRole('button', { name: /^(Cancel|Close)$/ })
      .first()
      .click()
    await expect(question()).toHaveCount(0)
  }
  /** What has the focus, in words; "body" is nowhere. */
  const focused = () =>
    on.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) return 'body'
      return `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.textContent ?? ''}`
        .trim()
        .slice(0, 90)
    })

  const sections = () =>
    phone
      ? on.getByRole('dialog', { name: 'Sections' })
      : on.locator('[aria-label="Sections"][data-slot="popover-content"]')
  const tick = (name: RegExp) =>
    sections().locator('label').filter({ hasText: name })

  const setUp = async () => {
    let ready = false
    for (let i = 0; i < 60 && !ready; i += 1) {
      const got = await call('shell::exec', {
        command: 'gh',
        args: ['--version'],
        cwd: shop,
      })
      ready = String(got.stdout).includes('made up')
      // The runner has a real one, further back in the PATH: never go on with that.
      if (!ready && got.exit_code === 0)
        throw new Error(`another gh answered: ${JSON.stringify(got)}`)
      if (!ready) await on.waitForTimeout(1_000)
    }
    if (!ready) throw new Error('the made-up gh never answered')
    say(
      'folder',
      await call('session::patch-meta', {
        session_id,
        set: { fs_scope: { root: shop } },
      }),
    )
    // The harness hears of new functions with a short delay.
    await on.waitForTimeout(5_000)
    await openSession(on, stack)
    const completed = stack.waitForTurnCompleted()
    await stack.send()
    say('turn', await completed)
    // The chat alone in its pane, so that the panel is a column beside it.
    say('traces', await call('ade::workspace::close', { screen: 'traces' }))
    say(
      'links',
      await call('harness::link', {
        session_id,
        items: [22, 23, 24, 25, 26, 27].map((n) => ({
          url: `${SHOP}/pull/${n}`,
        })),
      }),
    )
    say(
      'project',
      await call('harness::projects::create', {
        name: 'Shop',
        color: 'blue',
        folders: [shop],
        bring_existing: true,
      }),
    )
    await on.waitForTimeout(2_500)
  }

  /** Like a step, but it needs neither the page nor the stack. */
  const atEnd = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 1_200))
    }
  }
  /** After the last step: what holds for the whole test, and the verdict. */
  const finish = async () => {
    await atEnd(
      '19. The panel asked gh for nothing unknown, and the page threw nothing.',
      async () => {
        const kinds = new Map<string, number>()
        for (const line of calls()) {
          const kind = line.replace(/\b[0-9a-f]{40}\b/g, 'COMMIT')
          kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
        }
        for (const [kind, times] of kinds) say('gh', times, kind)
        expect(calls().filter((line) => line.startsWith('UNKNOWN'))).toEqual([])
        expect(problems).toEqual([])
      },
    )
    say('failed steps', name, failed)
    expect(failed).toEqual([])
    say('ALL STEPS DONE', name, `at ${age()} s`)
  }
  const stop = () => child.kill('SIGTERM')

  return {
    setUp,
    finish,
    stop,
    step,
    inBoth,
    pane,
    section,
    open,
    reread,
    row,
    act,
    menuOf,
    whenReady,
    asked,
    armed,
    readIt,
    menuButton,
    question,
    inQuestion,
    cancel,
    focused,
    sections,
    tick,
    say,
    call,
    calls,
    wrote,
    read,
    change,
    down,
    session_id,
    on,
  }
}

/**
 * One test with a stack of its own. Above each stands how long it has. "Took"
 * is measured, on 25 December; "estimated" steps had not run to their end yet.
 */
function panelTest(
  name: string,
  title: string,
  {
    phone = false,
    start = {},
  }: {
    phone?: boolean
    /** What differs from the usual start at the made-up GitHub. */
    start?: Record<number, Partial<Pull>>
  },
  steps: (kit: ReturnType<typeof prepare>) => Promise<void>,
) {
  test(title, async ({ page, stack, browser }) => {
    const small = phone ? await phonePage(browser) : null
    const on = small ?? page
    const kit = prepare(name, on, stack, phone, start)
    try {
      await kit.setUp()
      if (small) {
        await small.setViewportSize({ width: 390, height: 844 })
        await small.waitForTimeout(1_500)
      }
      await steps(kit)
      await kit.finish()
    } catch (error) {
      await on
        .screenshot({ path: `${PICS}/failed-${name}.png` })
        .catch(() => undefined)
      throw error
    } finally {
      kit.stop()
      await small?.context().close()
    }
  })
}

/** A finger instead of a pointer. It opens wide, because a phone's list of
 * chats is a drawer of its own, and takes its size after that. */
async function phonePage(browser: Browser): Promise<Page> {
  const finger = await browser.newContext({
    viewport: { width: 1280, height: 844 },
    hasTouch: true,
    colorScheme: 'light',
  })
  finger.setDefaultTimeout(15_000)
  return finger.newPage()
}

// 60 s, about 18 of them for the setup. 01 to 04 took 17: done at about 35.
panelTest(
  'rows',
  'the rows and their buttons (01 to 04)',
  {},
  async ({
    step,
    inBoth,
    pane,
    section,
    row,
    act,
    menuOf,
    whenReady,
    question,
    say,
    call,
    wrote,
    on,
  }) => {
    await step(
      '01. What needs newer workers does not show: no empty card, no error, no dead button.',
      async () => {
        await expect(act('Merge', 21)).toBeVisible({ timeout: 30_000 })
        const listed = (await call('engine::functions::list', {
          include_internal: true,
        })) as { functions?: { function_id: string }[] }
        const ids = (listed.functions ?? []).map((f) => f.function_id)
        expect(ids.length).toBeGreaterThan(20)
        const newer = ids.filter((id) =>
          /^shell::(servers|scm::publish)/.test(id),
        )
        expect(newer, 'this stack has them after all').toEqual([])
        const cards = await pane()
          .locator('section[data-reorder-item]:visible')
          .evaluateAll((all) =>
            all.map((card) => ({
              name: card.getAttribute('aria-label'),
              body: (card.children[1]?.textContent ?? '').trim().slice(0, 90),
            })),
          )
        say('cards', cards)
        expect(cards.filter(({ body }) => body === '')).toEqual([])
        expect(cards.map(({ name }) => name)).not.toContain('Servers')
        // The empty one is always there, for screen readers.
        await expect(
          pane().getByRole('alert').filter({ hasText: /\S/ }),
        ).toHaveCount(0)
        const project = pane().getByRole('region', {
          name: 'Project',
          exact: true,
        })
        await expect(project).toContainText('panel-totals')
        await expect(project).toContainText('1 changed file')
        // The project is there, but this harness keeps no scripts for it.
        await expect(project.getByText('Add a script')).toHaveCount(0)
        await expect(
          project.getByText(/Commit|Push|Open PR|Pull$/),
        ).toHaveCount(0)
        // The branch has its pull request, so not even the older prompt.
        await expect(project.getByText('Create pull request')).toHaveCount(0)
        await inBoth('01-without-newer-workers')
      },
    )

    await step('02. One button on each row, for what comes next.', async () => {
      const wanted: [string, number][] = [
        ['Merge', 21],
        ['Resolve', 22],
        ['Ready', 23],
        ['Fix', 24],
        ['Merge', 25],
        ['Merge', 26],
      ]
      for (const [word, number] of wanted)
        await expect(act(word, number), `${word} #${number}`).toBeVisible()
      const all = await section()
        .getByRole('button', { name: /^(Merge|Resolve|Ready|Fix) #/ })
        .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
      expect(all).toHaveLength(wanted.length)
      await expect(act('Merge', 21)).not.toHaveAttribute(
        'aria-disabled',
        'true',
      )
      for (const [number, why] of [
        [25, 'A review is missing.'],
        [26, 'It builds on #21, which has to go in first.'],
      ] as const) {
        await expect(act('Merge', number)).toHaveAttribute(
          'aria-disabled',
          'true',
        )
        await expect(act('Merge', number)).toHaveAccessibleDescription(why)
      }
      await on.mouse.move(5, 5)
      await inBoth('02-buttons')
      await act('Merge', 25).hover()
      await expect(
        on
          .locator('[data-slot="tooltip-content"]')
          .filter({ hasText: 'A review is missing.' }),
      ).toBeVisible()
      await inBoth('02-blocked-says-why')
      // Playwright itself waits until a greyed button is not grey.
      await act('Merge', 25).click({ force: true })
      await on.waitForTimeout(800)
      await expect(question()).toHaveCount(0)
    })

    const staysOnHover = async (name: string) => {
      const edge = await pane().boundingBox()
      if (!edge) throw new Error('no pane')
      say('pane', name, edge)
      for (const [word, number] of [
        ['Merge', 21],
        ['Resolve', 22],
        ['Fix', 24],
      ] as const) {
        const button = act(word, number)
        await row(number).hover({ position: { x: 60, y: 12 } })
        await on.waitForTimeout(300)
        await expect(button).toBeVisible()
        const seen = await button.evaluate((el) => {
          let opacity = 1
          for (let at: Element | null = el; at; at = at.parentElement)
            opacity *= Number(getComputedStyle(at).opacity)
          const box = el.getBoundingClientRect()
          const top = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          )
          return {
            opacity,
            onTop: el.contains(top),
            x: box.x,
            right: box.right,
          }
        })
        const menu = await row(number)
          .getByRole('button', { name: /^Actions for/ })
          .boundingBox()
        say('on hover', name, number, seen, menu)
        expect(seen.opacity).toBeGreaterThan(0.95)
        expect(seen.onTop).toBe(true)
        expect(seen.right).toBeLessThanOrEqual(edge.x + edge.width)
        expect(menu?.x ?? 0).toBeGreaterThanOrEqual(seen.right - 1)
        expect((menu?.x ?? 0) + (menu?.width ?? 0)).toBeLessThanOrEqual(
          edge.x + edge.width,
        )
      }
    }

    await step(
      '02a. For one built on another the menu gives the same reason as the button.',
      async () => {
        const before = wrote().length
        await menuOf(26)
        await expect(whenReady()).toHaveAttribute('aria-disabled', 'true')
        await expect(whenReady()).toHaveAccessibleDescription(
          'It builds on #21, which has to go in first.',
        )
        await on.screenshot({ path: `${PICS}/02a-built-on.png` })
        await whenReady().click({ force: true })
        await on.waitForTimeout(700)
        await on
          .getByRole('menuitemcheckbox', { name: /merge/i })
          .click({ force: true })
        await on.waitForTimeout(500)
        expect(wrote()).toHaveLength(before)
        await on.keyboard.press('Escape')
      },
    )

    await step(
      '03. The button stays while the pointer is on the row.',
      async () => {
        await staysOnHover('usual width')
        await inBoth('03-hover')
      },
    )

    await step('04. The same in a narrow panel.', async () => {
      const drag = async (by: number) => {
        const handle = on.getByRole('separator', { name: /^resize .*context/i })
        const box = await handle.boundingBox()
        if (!box) throw new Error('no handle')
        await on.mouse.move(box.x + box.width / 2, box.y + 300)
        await on.mouse.down()
        await on.mouse.move(box.x + by, box.y + 300, { steps: 8 })
        await on.mouse.up()
        await on.waitForTimeout(500)
      }
      await drag(260)
      const width = (await pane().boundingBox())?.width ?? 0
      say('narrow', width)
      expect(width).toBeLessThan(300)
      await staysOnHover('narrow')
      await inBoth('04-narrow')
      await drag(-60)
    })
  },
)

// 60 s, about 18 of them for the setup. 05 to 09 took 18: done at about 36.
panelTest(
  'merge',
  'Merge asks (05 to 09)',
  {},
  async ({
    step,
    inBoth,
    section,
    reread,
    act,
    question,
    inQuestion,
    cancel,
    focused,
    say,
    wrote,
    read,
    change,
    on,
  }) => {
    const head = read(21).headRefOid
    await step(
      '05. "Merge" asks, naming the commit and the branch; Cancel and Escape merge nothing.',
      async () => {
        const before = wrote().length
        await act('Merge', 21).click()
        await expect(question()).toBeVisible()
        for (const part of [
          'Merge acme/shop#21?',
          `commit ${head.slice(0, 7)}`,
          'from panel-totals into main',
          'squashed into one commit',
          'Checks: 3 passed.',
        ])
          await expect(question()).toContainText(part)
        // Enter never confirms by accident.
        await expect(inQuestion('Cancel')).toBeFocused()
        await inBoth('05-question')
        await cancel()
        await on.waitForTimeout(400)
        const afterCancel = await focused()
        await act('Merge', 21).click()
        await expect(question()).toBeVisible()
        await on.keyboard.press('Escape')
        await expect(question()).toHaveCount(0)
        await on.waitForTimeout(400)
        const afterEscape = await focused()
        say('focus', { afterCancel, afterEscape })
        expect(wrote()).toHaveLength(before)
        expect(read(21).state).toBe('OPEN')
        expect(afterCancel).toBe('button Merge #21')
        expect(afterEscape).toBe('button Merge #21')
        // Escape was for the question, not for the panel behind it.
        await expect(section()).toBeVisible()
      },
    )

    await step(
      '06. A commit pushed while it asks stops the merge.',
      async () => {
        const before = wrote().length
        await act('Merge', 21).click()
        await expect(question()).toContainText(`commit ${head.slice(0, 7)}`)
        change(21, { headRefOid: NO_HEAD })
        await inQuestion('Merge').click()
        await expect(question().getByRole('alert')).toContainText(
          'A newer commit, c0ffee0, was pushed meanwhile.',
          { timeout: 20_000 },
        )
        await inBoth('06-newer-commit')
        expect(wrote()).toHaveLength(before)
        expect(read(21).state).toBe('OPEN')
        await cancel()
      },
    )

    await step(
      '07. Asked again before the panel has read that push, it is about the new commit and can be answered.',
      async () => {
        await act('Merge', 21).click()
        await expect(question()).toContainText('commit c0ffee0')
        await expect(question().getByRole('alert')).toHaveCount(0)
        await expect(inQuestion('Merge')).toBeEnabled()
        await on.screenshot({ path: `${PICS}/07-asked-again.png` })
        await cancel()
      },
    )
    change(21, { headRefOid: head })

    await step('08. Another branch to go into stops it too.', async () => {
      await reread()
      const before = wrote().length
      await act('Merge', 21).click()
      await expect(question()).toContainText('into main')
      change(21, { baseRefName: 'release' })
      await inQuestion('Merge').click()
      await expect(question().getByRole('alert')).toContainText(
        'It goes into release now, no longer into main.',
        { timeout: 20_000 },
      )
      await inBoth('08-other-branch')
      expect(wrote()).toHaveLength(before)
      await cancel()
    })
    change(21, { baseRefName: 'main' })

    await step(
      '09. A yes merges once, exactly the commit it named.',
      async () => {
        await reread()
        const before = wrote().length
        await act('Merge', 21).click()
        await expect(question()).toContainText(`commit ${head.slice(0, 7)}`)
        // Twice, as an impatient hand does.
        await inQuestion('Merge').dblclick()
        await expect(question()).toHaveCount(0, { timeout: 20_000 })
        await on.waitForTimeout(2_000)
        say('merged with', wrote().slice(before))
        expect(wrote().slice(before)).toEqual([
          `pr merge 21 -R acme/shop --squash --match-head-commit ${head}`,
        ])
        expect(read(21).state).toBe('MERGED')
        await expect(act('Merge', 21)).toHaveCount(0)
        say('focus after the merge', await focused())
        await inBoth('09-merged')
      },
    )
  },
)

// 60 s, about 18 of them for the setup. 10 and 11 took 8, 12 and 12a are
// estimated at 13: done at about 39.
panelTest(
  'when-ready',
  '"Merge when ready", with the pointer and the keyboard (10 to 12a)',
  {},
  async ({
    step,
    inBoth,
    reread,
    row,
    act,
    menuOf,
    whenReady,
    armed,
    readIt,
    menuButton,
    question,
    focused,
    say,
    wrote,
    read,
    change,
    on,
  }) => {
    const waiting = read(25).headRefOid
    await step(
      '10. The first click on "Merge when ready" asks in the item, and merges nothing.',
      async () => {
        const before = wrote().length
        await menuOf(25)
        await on.screenshot({ path: `${PICS}/10-menu.png` })
        await whenReady().click()
        await expect(armed()).toBeVisible()
        await expect(armed()).toContainText(`Now at ${waiting.slice(0, 7)}.`)
        await expect(armed()).toHaveAccessibleDescription(
          new RegExp(`acme/shop#25, commit ${waiting.slice(0, 7)} into main`),
        )
        await expect(
          on.getByRole('status').filter({ hasText: 'Press again to confirm.' }),
        ).toHaveCount(1)
        await expect(question()).toHaveCount(0)
        const box = await armed().boundingBox()
        say('armed item', box)
        await on.screenshot({ path: `${PICS}/10-asks-light.png` })
        // Escape is for the question; the second one is for the menu.
        await on.keyboard.press('Escape')
        await expect(whenReady()).toBeVisible()
        await on.keyboard.press('Escape')
        await expect(on.getByRole('menu')).toHaveCount(0)
        // Left alone, it is as before after three seconds.
        await menuOf(25)
        await whenReady().click()
        await expect(armed()).toBeVisible()
        await expect(whenReady()).toBeVisible({ timeout: 5_000 })
        // A click elsewhere takes it back, and the menu with it.
        await whenReady().click()
        await expect(armed()).toBeVisible()
        await on
          .getByRole('textbox', { name: 'message composer', exact: true })
          .click({ force: true })
        await expect(on.getByRole('menu')).toHaveCount(0)
        await menuOf(25)
        await expect(whenReady()).toBeVisible()
        expect(wrote()).toHaveLength(before)
      },
    )

    await step(
      '11. A double click counts once, and the menu stays with the question.',
      async () => {
        const before = wrote().length
        await menuOf(25)
        await whenReady().dblclick()
        await expect(armed()).toBeVisible()
        await on.waitForTimeout(700)
        await expect(armed()).toBeVisible()
        expect(wrote()).toHaveLength(before)
        // The first is for the question, the second for the menu.
        await on.keyboard.press('Escape')
        await on.keyboard.press('Escape')
        await expect(on.getByRole('menu')).toHaveCount(0)
      },
    )

    await step(
      '12. The second click hands that commit to GitHub, and one click turns it off again.',
      async () => {
        const before = wrote().length
        await menuOf(25)
        await whenReady().click()
        await expect(armed()).toBeVisible()
        await readIt()
        await armed().click()
        await expect(on.getByRole('menu')).toHaveCount(0)
        await expect(question()).toHaveCount(0)
        await expect(row(25)).toContainText('merge when ready', {
          timeout: 20_000,
        })
        await expect(act('Merge', 25)).toHaveCount(0)
        await inBoth('12-waits')
        await menuOf(25)
        await expect(whenReady()).toHaveAttribute('aria-checked', 'true')
        await whenReady().click()
        await expect(row(25)).not.toContainText('merge when ready', {
          timeout: 20_000,
        })
        say('when ready', wrote().slice(before))
        expect(wrote().slice(before)).toEqual([
          `pr merge 25 -R acme/shop --auto --squash --match-head-commit ${waiting}`,
          'pr merge 25 -R acme/shop --disable-auto',
        ])
        expect(read(25).autoMergeRequest).toBeNull()
        expect(read(25).state).toBe('OPEN')
      },
    )

    if (read(25).autoMergeRequest) {
      // 12 didn't get to the end; what follows starts without it all the same.
      change(25, { autoMergeRequest: null })
      await reread()
    }

    await step(
      '12a. The same with the keyboard alone: a held key and two quick presses count once, and the focus comes back.',
      async () => {
        const before = wrote().length
        await row(25)
          .getByRole('button', { name: /^Actions for/ })
          .focus()
        await on.keyboard.press('Enter')
        await expect(on.getByRole('menu')).toBeVisible()
        for (let i = 0; i < 12; i += 1) {
          if ((await focused()).includes('Merge when ready')) break
          await on.keyboard.press('ArrowDown')
          await on.waitForTimeout(60)
        }
        expect(await focused()).toContain('Merge when ready')
        // Down twice without up is what a held key sends.
        await on.keyboard.down('Enter')
        await on.keyboard.down('Enter')
        await on.keyboard.down('Enter')
        await on.keyboard.up('Enter')
        await expect(armed()).toBeVisible()
        await expect(armed()).toBeFocused()
        expect(wrote()).toHaveLength(before)
        await on.keyboard.press('Escape')
        await expect(whenReady()).toBeFocused()
        // Two quick presses merge nothing.
        await on.keyboard.press('Enter')
        await on.keyboard.press('Enter')
        await expect(armed()).toBeVisible()
        await on.waitForTimeout(300)
        expect(wrote()).toHaveLength(before)
        await on.keyboard.press('Escape')
        await expect(whenReady()).toBeFocused()
        await on.keyboard.press('Space')
        await expect(armed()).toBeVisible()
        await readIt()
        await on.keyboard.press('Enter')
        await expect(on.getByRole('menu')).toHaveCount(0)
        await expect(row(25)).toContainText('merge when ready', {
          timeout: 20_000,
        })
        const after = await focused()
        say('focus after "Merge when ready"', after)
        expect(wrote().slice(before)).toEqual([
          `pr merge 25 -R acme/shop --auto --squash --match-head-commit ${waiting}`,
        ])
        expect(after).toBe(menuButton(25))
        change(25, { autoMergeRequest: null })
        await reread()
      },
    )
  },
)

// 60 s, about 18 of them for the setup. Estimated at 18: done at about 36.
panelTest(
  'changed',
  '"Merge when ready", and it changed in between (11a, 11b)',
  {},
  async ({
    step,
    inBoth,
    section,
    reread,
    menuOf,
    whenReady,
    armed,
    readIt,
    wrote,
    read,
    change,
    on,
  }) => {
    const waiting = read(25).headRefOid
    for (const [name, over, words] of [
      [
        '11a. A push between the two clicks stops it, and the row can be tried again.',
        { headRefOid: NO_HEAD },
        'A newer commit, c0ffee0, was pushed meanwhile. Nothing was merged.',
      ],
      [
        '11b. So does another branch to go into.',
        { baseRefName: 'release' },
        'It goes into release now, no longer into main. Nothing was merged.',
      ],
    ] as const)
      await step(name, async () => {
        try {
          await reread()
          const before = wrote().length
          await menuOf(25)
          await whenReady().click()
          await expect(armed()).toBeVisible()
          const item = armed()
          await readIt()
          change(25, over)
          await item.click()
          await expect(on.getByRole('menu')).toHaveCount(0)
          await expect(section().getByRole('alert')).toContainText(
            `#25: ${words}`,
            { timeout: 20_000 },
          )
          await inBoth(`${name.split('.')[0]}-refused`)
          expect(wrote()).toHaveLength(before)
          // The list was read again: the item is about what is there now.
          await on.waitForTimeout(1_500)
          await menuOf(25)
          await expect(whenReady()).toHaveAccessibleDescription(
            'headRefOid' in over ? /commit c0ffee0 into main/ : /into release/,
          )
          await on.keyboard.press('Escape')
          await section()
            .getByRole('button', { name: 'Dismiss', exact: true })
            .click()
        } finally {
          change(25, { headRefOid: waiting, baseRefName: 'main' })
          await reread()
        }
      })
  },
)

// 60 s, about 18 of them for the setup. Estimated at 14: done at about 32.
panelTest(
  'ready-now',
  '"Merge when ready", and nothing is missing (11c, 11d)',
  {},
  async ({
    step,
    inBoth,
    section,
    reread,
    act,
    menuOf,
    whenReady,
    asked,
    armed,
    readIt,
    wrote,
    read,
    change,
    on,
  }) => {
    await step(
      '11c. With nothing missing the item is grey and points at Merge.',
      async () => {
        try {
          change(25, { mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED' })
          await reread()
          await expect(act('Merge', 25)).not.toHaveAttribute(
            'aria-disabled',
            'true',
          )
          const before = wrote().length
          await menuOf(25)
          await expect(whenReady()).toHaveAttribute('aria-disabled', 'true')
          await expect(whenReady()).toHaveAccessibleDescription(
            'ready: use Merge',
          )
          await on.screenshot({ path: `${PICS}/11c-ready.png` })
          await whenReady().click({ force: true })
          await on.waitForTimeout(500)
          await expect(armed()).toHaveCount(0)
          expect(wrote()).toHaveLength(before)
          await on.keyboard.press('Escape')
          // Checks that are not required still run: the row has no Merge, so
          // the item asks about a merge now itself.
          await menuOf(27)
          await expect(whenReady()).not.toHaveAttribute('aria-disabled', 'true')
          await whenReady().click()
          await expect(
            on.getByRole('menuitemcheckbox', {
              name: asked('merge', 27),
              exact: true,
            }),
          ).toBeVisible()
          await expect(
            on.getByRole('menuitemcheckbox', { name: asked('merge', 27) }),
          ).toContainText(
            'Merges at once. If main has a merge queue, it goes in there instead.',
          )
          await on.screenshot({ path: `${PICS}/11c-merges-now.png` })
          expect(wrote()).toHaveLength(before)
          await on.keyboard.press('Escape')
        } finally {
          change(25, {
            mergeStateStatus: 'BLOCKED',
            reviewDecision: 'REVIEW_REQUIRED',
          })
          await on.keyboard.press('Escape')
          await reread()
        }
      },
    )

    await step(
      '11d. Asked about later, it merges nothing once nothing is missing, and says so.',
      async () => {
        try {
          const before = wrote().length
          await menuOf(25)
          await whenReady().click()
          await expect(armed()).toBeVisible()
          await readIt()
          // The review comes in, and the panel hasn't read that.
          change(25, { mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED' })
          await armed().click()
          await expect(section().getByRole('alert')).toContainText(
            '#25: Nothing is missing any more',
            { timeout: 20_000 },
          )
          await inBoth('11d-not-later')
          expect(wrote()).toHaveLength(before)
          expect(read(25).state).toBe('OPEN')
          // The list was read again: now it can be merged at once.
          await expect(act('Merge', 25)).not.toHaveAttribute(
            'aria-disabled',
            'true',
            { timeout: 20_000 },
          )
          await section()
            .getByRole('button', { name: 'Dismiss', exact: true })
            .click()
        } finally {
          change(25, {
            mergeStateStatus: 'BLOCKED',
            reviewDecision: 'REVIEW_REQUIRED',
          })
          await reread()
        }
      },
    )
  },
)

// 60 s, about 18 of them for the setup. The console waits 20 s for `gh`, the
// rest is estimated at 8: done at about 46. No room for anything else here.
panelTest(
  'too-late',
  'GitHub answers too late (12a2)',
  {},
  async ({
    step,
    inBoth,
    section,
    row,
    menuOf,
    whenReady,
    armed,
    readIt,
    wrote,
    change,
  }) => {
    await step(
      '12a2. When GitHub answers too late, it says that nobody knows, and shows how it stands.',
      async () => {
        change(25, { slow: true })
        const before = wrote().length
        await menuOf(25)
        await whenReady().click()
        await expect(armed()).toBeVisible()
        await readIt()
        await armed().click()
        const alert = section().getByRole('alert')
        await expect(alert).toContainText('No answer from GitHub', {
          // The console gives gh 20 seconds.
          timeout: 25_000,
        })
        await expect(alert).toContainText('It may have gone through.')
        await expect(alert).not.toContainText(/refused|not changed/i)
        // It did go through.
        await expect(row(25)).toContainText('merge when ready', {
          timeout: 20_000,
        })
        await inBoth('12a2-too-late')
        expect(wrote()).toHaveLength(before + 1)
        await section()
          .getByRole('button', { name: 'Dismiss', exact: true })
          .click()
      },
    )
  },
)

// 60 s, about 18 of them for the setup. Estimated at 16: done at about 34.
panelTest(
  'named',
  'only named in the chat, and the other buttons (12b, 13)',
  {},
  async ({
    step,
    inBoth,
    open,
    row,
    act,
    menuOf,
    whenReady,
    asked,
    readIt,
    say,
    call,
    calls,
    wrote,
    read,
    session_id,
    on,
  }) => {
    await step(
      '12b. One that is only named in the chat is read when its menu opens, and merges like the others.',
      async () => {
        const looks = () =>
          calls().filter((line) => line.startsWith('pr view 28 '))
        const start = wrote().length
        say(
          'named',
          await call('session::append', {
            session_id,
            message: {
              role: 'user',
              content: [{ type: 'text', text: `And ${SHOP}/pull/28 later.` }],
              timestamp: Date.now(),
            },
          }),
        )
        await expect(async () => {
          await open()
          await expect(row(28)).toBeVisible({ timeout: 2_000 })
        }).toPass({ timeout: 20_000 })
        expect(looks()).toEqual([])
        await menuOf(28)
        await expect(whenReady()).not.toHaveAttribute('aria-disabled', 'true', {
          timeout: 20_000,
        })
        expect(looks()).toHaveLength(1)
        const head = read(28).headRefOid
        const item = on.getByRole('menuitemcheckbox', {
          name: asked('turn-on-auto-merge', 28),
          exact: true,
        })
        await whenReady().click()
        await expect(item).toBeVisible()
        await on.screenshot({ path: `${PICS}/12b-named.png` })
        await readIt()
        await item.click()
        await expect(row(28)).toContainText('merge when ready', {
          timeout: 20_000,
        })
        expect(wrote().slice(start)).toEqual([
          `pr merge 28 -R acme/shop --auto --squash --match-head-commit ${head}`,
        ])
      },
    )

    await step(
      '13. "Ready" marks the draft at once; "Fix" and "Resolve" only write into the composer.',
      async () => {
        const before = wrote().length
        await act('Ready', 23).click()
        await expect(act('Merge', 23)).toBeVisible({ timeout: 20_000 })
        expect(wrote().slice(before)).toEqual(['pr ready 23 -R acme/shop'])
        const composer = on.getByRole('textbox', {
          name: 'message composer',
          exact: true,
        })
        await act('Fix', 24).click()
        await expect(composer).toContainText('Fix the failing checks', {
          timeout: 20_000,
        })
        await expect(composer).toContainText('lint')
        await expect(on.getByText("It's in the composer.")).toBeVisible()
        await inBoth('13-fix')
        await act('Resolve', 22).click()
        await expect(composer).toContainText('Resolve the conflicts')
        // The same thing twice is there once.
        await act('Fix', 24).click()
        await on.waitForTimeout(1_500)
        const text = (await composer.innerText()).split(
          'Fix the failing checks',
        )
        expect(text).toHaveLength(2)
        await composer.focus()
        await on.keyboard.press('ControlOrMeta+a')
        await on.keyboard.press('Backspace')
      },
    )
  },
)

// 60 s. 14 and 15 were done at 21, 20 is estimated at 10: done at about 31.
panelTest(
  'list',
  'dismissed ones, the sections, and no answer (14, 15, 20)',
  {},
  async ({
    step,
    inBoth,
    pane,
    section,
    row,
    menuOf,
    sections,
    tick,
    say,
    on,
    reread,
    act,
    wrote,
    down,
    whenReady,
    question,
  }) => {
    await step('14. A dismissed one is counted, and comes back.', async () => {
      await menuOf(21)
      await on.getByRole('menuitem', { name: 'Dismiss', exact: true }).click()
      const shown = section().getByRole('button', {
        name: 'Show dismissed · 1',
      })
      await expect(shown).toBeVisible({ timeout: 20_000 })
      await expect(row(21)).toHaveCount(0)
      await expect(shown).toHaveAttribute('aria-expanded', 'false')
      await shown.click()
      const back = section().getByRole('button', {
        name: 'Show acme/shop#21 again',
        exact: true,
      })
      await expect(back).toBeVisible()
      await expect(back).toContainText('Show totals in the till')
      await inBoth('14-dismissed')
      await back.click()
      await expect(row(21)).toBeVisible({ timeout: 20_000 })
      await expect(section().getByText(/Show dismissed/)).toHaveCount(0)
    })

    await step(
      '15. A right-click opens the list of sections; one row can go, the context window can come.',
      async () => {
        const project = pane().getByRole('region', {
          name: 'Project',
          exact: true,
        })
        await project
          .getByRole('button', { name: 'Project' })
          .first()
          .click({ button: 'right' })
        await expect(sections()).toBeVisible()
        await expect(
          sections().getByText('Servers', { exact: true }),
        ).toHaveCount(0)
        await inBoth('15-sections')
        await tick(/^Branch/).click()
        await tick(/^Context window/).click()
        const limits = tick(/^Limits/)
        const hasLimits = (await limits.count()) > 0
        if (hasLimits) await limits.click()
        await on.waitForTimeout(1_500)
        if (hasLimits) await limits.scrollIntoViewIfNeeded()
        await on.screenshot({ path: `${PICS}/15-chosen.png` })
        await on.keyboard.press('Escape')
        await expect(sections()).toHaveCount(0)
        await expect(
          project.getByRole('button', { name: 'Branch panel-totals' }),
        ).toHaveCount(0)
        const context = pane().getByRole('region', {
          name: 'Context window',
          exact: true,
        })
        await expect(context).toBeVisible({ timeout: 20_000 })
        await expect(context).toContainText('% used')
        say('context', await context.innerText())
        // Nobody has an account here: ticked, and still no empty card.
        await expect(
          pane().getByRole('region', { name: 'Limits', exact: true }),
        ).toHaveCount(0)
        await context.scrollIntoViewIfNeeded()
        await inBoth('15-context-window')
        await pane()
          .getByRole('button', { name: 'Sections', exact: true })
          .click()
        await sections()
          .getByRole('button', { name: 'Reset to default' })
          .click()
        await on.keyboard.press('Escape')
        await expect(context).toHaveCount(0)
        await expect(
          project.getByRole('button', { name: 'Branch panel-totals' }),
        ).toBeVisible()
      },
    )

    await step(
      '20. When GitHub gives no answer the buttons are grey and say why, and come back with it.',
      async () => {
        const before = wrote().length
        const grey = [
          ['Merge', 21],
          ['Resolve', 22],
          ['Ready', 23],
          ['Fix', 24],
        ] as const
        await expect(act('Ready', 23)).not.toHaveAttribute(
          'aria-disabled',
          'true',
        )
        down(true)
        try {
          await reread()
          for (const [word, number] of grey) {
            await expect(act(word, number)).toHaveAttribute(
              'aria-disabled',
              'true',
            )
            await expect(act(word, number)).toHaveAccessibleDescription(
              'GitHub gave no answer.',
            )
          }
          await expect(row(21)).toContainText('Checks unavailable')
          await on.mouse.move(5, 5)
          await inBoth('20-no-answer')
          await act('Merge', 21).click({ force: true })
          await act('Ready', 23).click({ force: true })
          await on.waitForTimeout(500)
          await expect(question()).toHaveCount(0)
          await menuOf(25)
          await expect(whenReady()).toHaveAttribute('aria-disabled', 'true')
          await expect(whenReady()).toHaveAccessibleDescription(
            'error connecting to api.github.com',
          )
          await on.screenshot({ path: `${PICS}/20-menu.png` })
          await on.keyboard.press('Escape')
          expect(wrote()).toHaveLength(before)
        } finally {
          down(false)
        }
        await reread()
        for (const [word, number] of grey)
          await expect(act(word, number)).not.toHaveAttribute(
            'aria-disabled',
            'true',
          )
      },
    )
  },
)

// 60 s, about 20 of them for the setup. Estimated at 10: done at about 30.
// #23 is ready from the start here: 13 does that elsewhere.
panelTest(
  'phone',
  'on a phone (16 to 18)',
  { phone: true, start: { 23: { isDraft: false, mergeStateStatus: 'CLEAN' } } },
  async ({
    step,
    inBoth,
    pane,
    section,
    row,
    act,
    whenReady,
    armed,
    question,
    inQuestion,
    cancel,
    sections,
    say,
    wrote,
    on,
  }) => {
    await step(
      '16. On a phone every button is in sight and wide enough for its row.',
      async () => {
        for (const [word, number] of [
          ['Resolve', 22],
          ['Merge', 23],
          ['Fix', 24],
          ['Merge', 25],
        ] as const) {
          const box = await act(word, number).boundingBox()
          const menu = await row(number)
            .getByRole('button', { name: /^Actions for/ })
            .boundingBox()
          say('phone', number, box, menu)
          expect(box).not.toBeNull()
          expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390)
          expect((menu?.x ?? 0) + (menu?.width ?? 0)).toBeLessThanOrEqual(390)
        }
        await inBoth('16-phone')
      },
    )

    await step(
      '17. The question fits on a phone, and Cancel leaves the drawer open.',
      async () => {
        const before = wrote().length
        await act('Merge', 23).click()
        await expect(question()).toBeVisible()
        const box = await question().boundingBox()
        say('phone question', box)
        expect(box?.x ?? -1).toBeGreaterThanOrEqual(0)
        expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390)
        await expect(inQuestion('Merge')).toBeInViewport()
        await inBoth('17-phone-question')
        await cancel()
        expect(wrote()).toHaveLength(before)
        await expect(section()).toBeVisible()
      },
    )

    await step(
      '17a. The question in the menu fits on a phone too.',
      async () => {
        const before = wrote().length
        await row(25)
          .getByRole('button', { name: /^Actions for/ })
          .tap()
        await whenReady().tap()
        await expect(armed()).toBeVisible()
        await on.waitForTimeout(400)
        const box = await on.getByRole('menu').boundingBox()
        say('phone menu', box)
        await on.screenshot({ path: `${PICS}/17a-phone-asks.png` })
        expect(box?.x ?? -1).toBeGreaterThanOrEqual(0)
        expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390)
        expect(wrote()).toHaveLength(before)
      },
    )

    await step('18. The sections are a sheet on a phone.', async () => {
      await pane()
        .getByRole('button', { name: 'Sections', exact: true })
        .click()
      await expect(sections()).toBeVisible()
      await inBoth('18-phone-sections')
      await on.keyboard.press('Escape')
      await expect(sections()).toHaveCount(0)
    })
  },
)
