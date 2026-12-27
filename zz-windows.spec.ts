import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium, type CDPSession, type Page } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

// What does one console window cost the others? N windows on one engine, then
// one thing at a time in the first window or on the engine.
const N = Number(process.env.WINDOWS ?? '1')
const BACKGROUND = process.env.BACKGROUND === '1'
const TRACES = process.env.TRACES !== '0'
const PROFILE = process.env.PROFILE === '1'
const LABEL = process.env.LABEL ?? 'main'
const OUT = process.env.TRY_PICS as string

test.use({
  scenario: 'console-streamed-text',
  viewport: { width: 1280, height: 900 },
  trace: 'off',
  video: 'off',
})
test.setTimeout(900_000)

interface Win {
  page: Page
  cdp: CDPSession
  frames: Record<string, number>
  count: number
  bytes: number
}
type Metrics = Record<string, number>

const KEYS = [
  'TaskDuration',
  'ScriptDuration',
  'LayoutDuration',
  'RecalcStyleDuration',
]

/** Processor seconds used so far, by program. */
function cpu(): Metrics {
  const out: Metrics = {}
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const key = /chrom|headless/i.test(name) ? 'chromium' : name
      if (!/^(chromium|iii|ade|session-manager|harness|state|queue)$/.test(key))
        continue
      out[key] = (out[key] ?? 0) + (Number(rest[11]) + Number(rest[12])) / 100
    } catch {
      // It ended meanwhile.
    }
  }
  return out
}

async function metrics(win: Win): Promise<Metrics> {
  const { metrics } = await win.cdp.send('Performance.getMetrics')
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]))
}

/** Tabs of one real browser window, all behind an empty one: hidden for the page. */
class HiddenTabs {
  private next = 0
  private readonly answers = new Map<number, (value: unknown) => void>()
  readonly sessions: string[] = []
  private constructor(
    private readonly browser: ChildProcess,
    private readonly socket: WebSocket,
  ) {
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(String(data))
      this.answers.get(message.id)?.(message.result ?? message.error)
      this.answers.delete(message.id)
    })
  }
  static async open(url: string, count: number): Promise<HiddenTabs> {
    const browser = spawn(chromium.executablePath(), [
      '--remote-debugging-port=0', `--user-data-dir=${mkdtempSync('/tmp/tabs-')}`,
      '--no-first-run', '--no-sandbox', '--disable-gpu', 'about:blank',
    ])
    const address = await new Promise<string>((resolve) => {
      let text = ''
      browser.stderr?.on('data', (chunk) => {
        text += chunk
        const found = /DevTools listening on (ws:\S+)/.exec(text)?.[1]
        if (found) resolve(found)
      })
    })
    const socket = new WebSocket(address)
    await new Promise((resolve) => socket.addEventListener('open', resolve))
    const tabs = new HiddenTabs(browser, socket)
    for (let i = 0; i < count; i++) {
      const { targetId } = await tabs.send('Target.createTarget', { url, background: true })
      const { sessionId } = await tabs.send('Target.attachToTarget', { targetId, flatten: true })
      await tabs.send('Performance.enable', {}, sessionId)
      tabs.sessions.push(sessionId)
      if (i % 5 === 4) await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
    return tabs
  }
  // biome-ignore lint/suspicious/noExplicitAny: whatever the protocol answers.
  send(method: string, params: unknown = {}, sessionId?: string): Promise<any> {
    const id = ++this.next
    this.socket.send(JSON.stringify({ id, method, params, sessionId }))
    return new Promise((resolve) => this.answers.set(id, resolve))
  }
  async evaluate(expression: string): Promise<unknown[]> {
    return Promise.all(this.sessions.map(async (session) =>
      (await this.send('Runtime.evaluate', { expression, returnByValue: true }, session)).result?.value))
  }
  async metrics(): Promise<Metrics[]> {
    return Promise.all(this.sessions.map(async (session) => {
      const { metrics } = await this.send('Performance.getMetrics', {}, session)
      return Object.fromEntries(metrics.map((m: { name: string; value: number }) => [m.name, m.value]))
    }))
  }
  close() {
    this.browser.kill()
  }
}

/** The function a frame delivers or answers, without this window's own id. */
function frameName(text: string): string {
  const id = /"function_id":"([^"]+)"/.exec(text)?.[1]
  const type = /"type":"([^"]+)"/.exec(text)?.[1] ?? '?'
  return id
    ? id.replace(/::[0-9a-f-]{8,}$/i, '').replace(/_live_\d+$/, '_live')
    : type
}

async function watch(page: Page): Promise<Win> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const win: Win = { page, cdp, frames: {}, count: 0, bytes: 0 }
  page.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      const text = String(payload)
      win.count += 1
      win.bytes += text.length
      const name = frameName(text)
      win.frames[name] = (win.frames[name] ?? 0) + 1
    }),
  )
  return win
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
}
const round = (value: number) => Math.round(value * 10) / 10

test(`${N} windows`, async ({ page, context, stack }) => {
  mkdirSync(OUT, { recursive: true })
  const report: Record<string, unknown> = { label: LABEL, windows: N, background: BACKGROUND }
  const phases: Record<string, unknown> = {}

  // Key press to the change on screen, as the page itself sees it.
  await context.addInitScript(() => {
    const w = window as unknown as { __long: number[]; __keys: number[] }
    w.__long = []
    w.__keys = []
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.__long.push(entry.duration)
    }).observe({ type: 'longtask', buffered: true })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === 'keydown') w.__keys.push(entry.duration)
    }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as never)
  })

  const first = await watch(page)
  await openSession(page, stack)
  const windows: Win[] = [first]
  let hidden: HiddenTabs | null = null
  if (!TRACES) {
    await stack.invoke('ade::workspace::close', { screen: 'traces' })
    await expect(page.locator('section[aria-label="traces"]')).toHaveCount(0)
  }
  const openedAt = Date.now()
  if (BACKGROUND && N > 1) hidden = await HiddenTabs.open(stack.consoleUrl, N - 1)
  while (!BACKGROUND && windows.length < N) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(5, N - windows.length) }, async () => {
        const win = await watch(await context.newPage())
        await win.page.goto(stack.consoleUrl)
        await expect(win.page.locator('[data-chat-session-id]').first()).toBeAttached({ timeout: 60_000 })
        return win
      }),
    )
    windows.push(...batch)
  }
  report.opening_ms = Date.now() - openedAt
  await page.bringToFront()
  // Opening is over when the engine has had nothing to do for a while.
  const quietFrom = Date.now()
  for (let calm = 0; calm < 3 && Date.now() - quietFrom < 60_000; ) {
    const before = cpu().iii ?? 0
    await page.waitForTimeout(1_500)
    calm = (cpu().iii ?? 0) - before < 0.12 ? calm + 1 : 0
  }
  report.quiet_after_ms = Date.now() - quietFrom
  const seen = await Promise.all(
    windows.map((win) =>
      win.page.evaluate(() => ({
        visibility: document.visibilityState,
        chat: document.querySelector('[data-chat-session-id]')?.getAttribute('data-chat-session-id'),
        tabs: document.querySelectorAll('[role=tab][data-tab-id]').length,
      })),
    ),
  )
  const states = hidden ? await hidden.evaluate('document.visibilityState + " " + document.querySelectorAll("[data-chat-session-id]").length') : []
  report.hidden = states.filter((s) => String(s).startsWith('hidden')).length
  report.hidden_with_a_chat = states.filter((s) => s === 'hidden 1').length
  report.traces = TRACES
  report.moving = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => {
    const effect = a.effect as KeyframeEffect | null
    return `${(a as CSSAnimation).animationName ?? 'script'} on ${effect?.target?.tagName} ${String(effect?.target?.getAttribute('class')).slice(0, 80)}`
  }))
  report.showing_the_chat = seen.filter((s) => s.chat === stack.ready.session.id).length

  const phase = async (name: string, act: () => Promise<Record<string, unknown> | void>) => {
    const before = [...(await Promise.all(windows.map(metrics))), ...((await hidden?.metrics()) ?? [])]
    if (PROFILE) {
      await first.cdp.send('Profiler.enable')
      await first.cdp.send('Profiler.start')
    }
    const cpuBefore = cpu()
    for (const win of windows) {
      win.frames = {}
      win.count = 0
      win.bytes = 0
    }
    await page.evaluate(() => {
      const w = window as unknown as { __long: number[]; __keys: number[] }
      w.__long = []
      w.__keys = []
    })
    const began = Date.now()
    const extra = (await act()) ?? {}
    await page.waitForTimeout(1_500)
    const took = Date.now() - began
    const cpuAfter = cpu()
    const after = [...(await Promise.all(windows.map(metrics))), ...((await hidden?.metrics()) ?? [])]
    if (PROFILE) {
      const { profile } = await first.cdp.send('Profiler.stop')
      writeFileSync(path.join(OUT, `${name.replace(/\W+/g, '-')}.cpuprofile`), JSON.stringify(profile))
    }
    const own = await page.evaluate(() => {
      const w = window as unknown as { __long: number[]; __keys: number[] }
      return { long: w.__long, keys: w.__keys }
    })
    const cost = after.map((_, i) =>
      Object.fromEntries(KEYS.map((k) => [k, (after[i][k] - before[i][k]) * 1000])),
    )
    const others = cost.slice(1)
    phases[name] = {
      took_ms: took,
      ...extra,
      first_window_ms: Object.fromEntries(KEYS.map((k) => [k, round(cost[0][k])])),
      other_window_ms: Object.fromEntries(KEYS.map((k) => [k, round(median(others.map((c) => c[k])))])),
      all_others_task_ms: round(others.reduce((sum, c) => sum + c.TaskDuration, 0)),
      first_frames: first.count,
      other_frames: median(windows.slice(1).map((w) => w.count)),
      other_bytes: median(windows.slice(1).map((w) => w.bytes)),
      other_frame_names: windows[1]?.frames ?? {},
      first_frame_names: first.frames,
      longest_task_ms: round(Math.max(0, ...own.long)),
      key_to_paint_ms: own.keys.map(round),
      cpu_ms: Object.fromEntries(
        Object.keys(cpuAfter).map((k) => [k, round((cpuAfter[k] - (cpuBefore[k] ?? 0)) * 1000)]),
      ),
    }
    console.log('PHASE', LABEL, N, BACKGROUND ? 'hidden' : 'visible', TRACES ? 'traces' : 'chat only', name, JSON.stringify(phases[name]))
  }

  await phase('nothing', async () => page.waitForTimeout(5_000))

  const leave = () => page.locator('body').click({ position: { x: 4, y: 4 } })
  await phase('open 5 tabs', async () => {
    const shown: number[] = []
    const count = () => page.locator('[role=tablist][aria-label="Workspace tabs"] [role=tab]').count()
    for (let i = 0; i < 5; i++) {
      await leave()
      const had = await count()
      await page.evaluate((had) => {
        const w = window as unknown as { __shown: Promise<number> }
        w.__shown = new Promise((resolve) => {
          let from = 0
          window.addEventListener('keydown', () => { from = performance.now() }, { capture: true, once: true })
          const strip = () => document.querySelectorAll('[role=tablist][aria-label="Workspace tabs"] [role=tab]').length
          const check = () => {
            if (from && strip() > had) resolve(performance.now() - from)
            else requestAnimationFrame(check)
          }
          requestAnimationFrame(check)
        })
      }, had)
      await page.keyboard.press('Alt+t')
      shown.push(round(await page.evaluate(() => (window as unknown as { __shown: Promise<number> }).__shown)))
      await page.waitForTimeout(400)
    }
    return { key_to_tab_ms: shown }
  })
  await phase('switch tabs 10 times', async () => {
    await leave()
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press(i % 2 ? 'Alt+1' : 'Alt+2')
      await page.waitForTimeout(300)
    }
  })
  await page.keyboard.press('Alt+1')
  await page.waitForTimeout(1_000)

  const divider = page.getByRole('separator', { name: 'resize panels' }).first()
  await phase('drag the divider 5 times', async () => {
    if ((await divider.count()) === 0) return { skipped: 'no divider' }
    for (let i = 0; i < 5; i++) {
      const box = await divider.boundingBox()
      if (!box) return { skipped: 'no divider' }
      const y = box.y + box.height / 2
      await page.mouse.move(box.x + 3, y)
      await page.mouse.down()
      for (let step = 1; step <= 20; step++) {
        await page.mouse.move(box.x + 3 + (i % 2 ? 1 : -1) * step * 6, y)
        await page.waitForTimeout(16)
      }
      await page.mouse.up()
      await page.waitForTimeout(300)
    }
  })

  const now = () => Date.now()
  const words = 'The answer grows word by word while every window that shows it draws it again. '
  const answer = async (session_id: string, updates: number) => {
    const entry_id = `measure-${session_id}-${now()}`
    const base = { role: 'assistant', stop_reason: 'end', model: 'fixture-model', provider: 'fixture', timestamp: now(), streaming: true }
    await stack.invoke('session::set-status', { session_id, status: 'working' })
    await stack.invoke('session::append', { session_id, entry_id, message: { ...base, content: [{ type: 'text', text: '' }] } })
    for (let i = 1; i <= updates; i++) {
      const next = now() + 50
      await stack.invoke('session::update-message', { session_id, entry_id, streaming: true, content: [{ type: 'text', text: words.repeat(i) }] })
      await page.waitForTimeout(Math.max(0, next - now()))
    }
    await stack.invoke('session::update-message', { session_id, entry_id, stop_reason: 'end', content: [{ type: 'text', text: words.repeat(updates) }] })
    await stack.invoke('session::set-status', { session_id, status: 'done' })
  }
  await phase('a streaming answer in the chat on screen', async () => {
    const composer = page.getByLabel('message composer').first()
    await composer.click()
    const run = answer(stack.ready.session.id, 60)
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('a')
      await page.waitForTimeout(200)
    }
    await run
  })
  await phase('a streaming answer in a chat no window shows', async () => {
    const made = (await stack.invoke('session::create', { title: 'Elsewhere' })) as { session_id: string }
    await answer(made.session_id, 60)
  })
  await phase('10 other chats start and finish', async () => {
    for (let i = 0; i < 10; i++) {
      const made = (await stack.invoke('session::create', { title: `Other ${i}` })) as { session_id: string }
      await stack.invoke('session::set-status', { session_id: made.session_id, status: 'working' })
      await stack.invoke('session::set-status', { session_id: made.session_id, status: 'done' })
      await page.waitForTimeout(150)
    }
  })

  report.tabs_in_other_windows = await Promise.all(
    windows.slice(1, 4).map((w) => w.page.locator('[role=tablist][aria-label="Workspace tabs"] [role=tab]').count()),
  )
  report.phases = phases
  writeFileSync(path.join(OUT, `windows-${LABEL}-${N}${BACKGROUND ? '-hidden' : ''}${TRACES ? '' : '-chat-only'}.json`), JSON.stringify(report, null, 2))
  await page.screenshot({ path: path.join(OUT, `first-${LABEL}-${N}.png`) })
  if (windows[1]) await windows[1].page.screenshot({ path: path.join(OUT, `second-${LABEL}-${N}.png`), timeout: 10_000 }).catch(() => undefined)
  hidden?.close()
  console.log('REPORT', JSON.stringify({ ...report, phases: undefined }))
})
