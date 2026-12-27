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
import { expect, type HarnessStack, openSession } from './harness-stack'

/**
 * The stack ends itself this many seconds after it is ready, whatever still
 * runs, and the page then says "engine lost" over everything. It is built into
 * the binary (`scenario_ms` of `streamed-text`), nothing here can change it.
 *
 * The setup takes about 18 of them. So a test has about 30 for its steps, and
 * should be done at about 48. Each step says in the log at which second it was
 * done. One more step that doesn't fit goes into a test of its own. The
 * scenario of the servers is ours (`chat_servers.rs`) and lives longer.
 */
export const STACK_LIVES = 60

export const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
export const PICS = process.env.TRY_PICS as string
export const SHOP = 'https://github.com/acme/shop'

export interface Pull {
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

export const check = (name: string, bucket = 'pass') => ({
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
export function prepare(
  name: string,
  on: Page,
  stack: HarnessStack,
  {
    phone = false,
    start = {},
    lives = STACK_LIVES,
    pullRequests = true,
  }: {
    phone?: boolean
    /** What differs from the usual start at the made-up GitHub. */
    start?: Record<number, Partial<Pull>>
    lives?: number
    /** Whether the steps are about them: linked, and in sight before each. */
    pullRequests?: boolean
  } = {},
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
  const step = async (
    name: string,
    run: () => Promise<void>,
    { panel = true }: { panel?: boolean } = {},
  ) => {
    if (age() > lives - 3) {
      // Not tried is not fine: it counts as failed, and says why.
      failed.push(`${name} (NOT TRIED)`)
      say('NOT TRIED', name, `the stack is ${age()} of ${lives} s old`)
      return
    }
    try {
      if (panel) await (pullRequests ? open() : openPane())
      await run()
      say('OK', name, `at ${age()} s`)
    } catch (error) {
      failed.push(name)
      const ended = age() >= lives ? 'THE STACK HAS ENDED ITSELF.' : ''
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
    // The first Escape in a menu can be for the question in its item.
    const left = on.locator('[role="menu"][data-open], [role="alertdialog"]')
    for (let i = 0; i < 3 && (await left.count()) > 0; i += 1) {
      await on.keyboard.press('Escape').catch(() => undefined)
      await on.waitForTimeout(250)
    }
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
  const openPane = async () => {
    const button = on.locator('[data-context-pane-button]')
    // The chat is drawn anew when the screen beside it closes, and its panel
    // with it: open is only one that stays open.
    await expect(async () => {
      if (phone) {
        if (!(await pane().isVisible())) await button.click({ timeout: 2_000 })
      } else if (
        (await button.getAttribute('aria-label', { timeout: 2_000 })) !==
        'Hide context pane'
      )
        await button.click({ timeout: 2_000 })
      await expect(pane()).toBeVisible({ timeout: 2_000 })
      await on.waitForTimeout(1_200)
      expect(await pane().isVisible()).toBe(true)
    }).toPass({ timeout: 25_000 })
  }
  const open = async () => {
    await openPane()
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
  /** The one that is open: the last one stays in the page while it fades. */
  const menu = () => on.locator('[role="menu"][data-open]')
  const menuOf = async (number: number) => {
    await expect(menu()).toHaveCount(0)
    await row(number).hover()
    await section()
      .getByRole('button', {
        name: `Actions for acme/shop#${number}`,
        exact: true,
      })
      .click()
    await expect(menu()).toBeVisible()
  }
  const whenReady = () =>
    menu().getByRole('menuitemcheckbox', {
      name: 'Merge when ready',
      exact: true,
    })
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
    menu().getByRole('menuitemcheckbox', {
      name: asked('turn-on-auto-merge', 25),
      exact: true,
    })
  /** A second click counts half a second after the first, not sooner. */
  const readIt = () => on.waitForTimeout(700)
  const menuButton = (number: number) =>
    `button Actions for acme/shop#${number}`
  /**
   * "merge when ready" on the row, whole: measured against everything that
   * could cut it off, and seen by a point at its end.
   */
  const armedIsWhole = async (where: string, number: number) => {
    await expect(row(number)).toContainText('merge when ready', {
      timeout: 20_000,
    })
    await row(number).scrollIntoViewIfNeeded()
    await on.mouse.move(5, 5)
    await on.waitForTimeout(300)
    const seen = await row(number).evaluate((el) => {
      const words = [...el.querySelectorAll('span')]
        .filter((span) =>
          /^(· )?merge when ready$/.test((span.textContent ?? '').trim()),
        )
        .at(-1)
      if (!words) return null
      const range = document.createRange()
      range.selectNodeContents(words)
      const box = range.getBoundingClientRect()
      let left = 0
      let right = window.innerWidth
      for (let at = words.parentElement; at; at = at.parentElement) {
        if (getComputedStyle(at).overflowX === 'visible') continue
        const edge = at.getBoundingClientRect()
        left = Math.max(left, edge.left)
        right = Math.min(right, edge.right)
      }
      const end = document.elementFromPoint(
        box.right - 2,
        box.y + box.height / 2,
      )
      const button = words.closest('button')
      return {
        width: box.width,
        cut: Math.max(0, left - box.left) + Math.max(0, box.right - right),
        onTop: words.contains(end),
        line: button?.textContent,
        label: button?.getAttribute('aria-label'),
        tags: el.querySelectorAll('[data-pr-state]').length,
      }
    })
    say('merge when ready', where, number, seen)
    expect(seen).not.toBeNull()
    expect(seen?.width).toBeGreaterThan(50)
    expect(seen?.cut).toBeLessThanOrEqual(0.5)
    expect(seen?.onTop).toBe(true)
    expect(seen?.label).toContain('merge when ready')
    // It stands in the place of "Open".
    expect(seen?.tags).toBe(0)
  }
  /** Moves the panel's edge; to the right makes it narrower. */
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
    // Beside another screen the chat is narrow, and its panel only a drawer over
    // it. Once it is wide the saved setting counts again, and that is folded in.
    if (!phone) {
      const column = on.locator('aside[aria-label="Context pane"]')
      await expect(column).toBeAttached({ timeout: 20_000 })
      await expect(column).not.toHaveAttribute('data-narrow', /.*/, {
        timeout: 20_000,
      })
      await on.waitForTimeout(500)
    }
    if (!pullRequests) return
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
    openPane,
    section,
    open,
    reread,
    row,
    act,
    menu,
    menuOf,
    armedIsWhole,
    drag,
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

/** A finger instead of a pointer. It opens wide, because a phone's list of
 * chats is a drawer of its own, and takes its size after that. */
export async function phonePage(browser: Browser): Promise<Page> {
  const finger = await browser.newContext({
    viewport: { width: 1280, height: 844 },
    hasTouch: true,
    colorScheme: 'light',
  })
  finger.setDefaultTimeout(15_000)
  return finger.newPage()
}
