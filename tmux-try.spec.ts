import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { expect, type Page, test } from '@playwright/test'
import { buildFixture, type FixtureFiles, serveFixture } from './tmux-try-fixture-page'
const pics = process.env.TRY_PICS as string
test.use({ viewport: { width: 1100, height: 620 }, video: 'off' })
let files: FixtureFiles
test.beforeAll(async () => { test.setTimeout(120_000); files = await buildFixture('tmux-try') })
let child: ChildProcess | null = null
let socket = ''
const tmux = (...args: string[]) => execFileSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], { env: { ...process.env, LC_ALL: 'C.UTF-8', TERM: 'xterm-256color' } }).toString().trim()
test.beforeEach(({}, info) => {
  socket = `try-${info.workerIndex}-${Date.now()}`
  tmux('new-session', '-d', '-x', '100', '-y', '30', 'env PS1="READY$ " bash --norc -i')
  tmux('set', '-g', 'mouse', 'on')
})
test.afterEach(() => { child?.stdin?.end(); child = null; try { tmux('kill-server') } catch {} })
async function start(page: Page, query: string) {
  const errors: string[] = []; const opens: string[] = []; const resizes: string[] = []
  page.on('pageerror', (e) => { errors.push(String(e)); console.log('PAGE', String(e.stack).slice(0, 400)) })
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)) })
  let sequence = 0, id = 0
  await page.exposeFunction('pty', async (fn: string, p: any) => {
    if (fn === 'tmux::terminal::open') {
      opens.push(`${p.cols}x${p.rows}`)
      const terminal_id = `t${++id}`; sequence = 0
      child?.stdin?.end()
      child = spawn('python3', [`${process.env.TRY_DIR}/tmux-try-pty.py`, String(p.cols), String(p.rows), 'tmux', '-L', socket, '-T', 'hyperlinks', '-u', 'attach-session', '-t', '$0'], { stdio: ['pipe', 'pipe', 'inherit'] })
      let rest = ''
      child.stdout?.on('data', (d) => { const lines = (rest + d).split('\n'); rest = lines.pop() ?? ''; for (const data of lines) if (data !== 'EOF') void page.evaluate((e) => (window as any).output(e), { terminal_id, sequence: ++sequence, data, eof: false, exit_code: null, error: null }).catch(() => {}) })
      return { terminal_id, access_key: 'k', session_id: '$0' }
    }
    if (fn === 'tmux::terminal::write') { child?.stdin?.write(`${JSON.stringify({ data: p.data })}\n`); return { written: 1 } }
    if (fn === 'tmux::terminal::resize') { resizes.push(`${p.cols}x${p.rows}`); child?.stdin?.write(`${JSON.stringify({ cols: p.cols, rows: p.rows })}\n`); return { cols: p.cols, rows: p.rows } }
    if (fn === 'tmux::terminal::close') { child?.stdin?.end(); return { closed: true } }
    return { error: `no ${fn}` }
  })
  await serveFixture(page, 'http://ade.test', files)
  await page.goto(`http://ade.test/?${query}`)
  return { errors, opens, resizes }
}
const pane = () => tmux('capture-pane', '-p')
const size = () => tmux('display', '-p', '#{client_width}x#{client_height}')
const grid = (page: Page) => page.evaluate(() => (window as any).grid)
for (const [query, n] of [['dark', 1], ['light', 1], ['old', 1], ['broken', 1], ['broken', 2], ['broken', 3], ['nowasm', 1], ['nowasm', 2]] as const) {
  test(`tmux: ${query} ${n}`, async ({ page }) => {
    const own = query !== 'dark' && query !== 'light'
    if (query === 'nowasm') await page.addInitScript(() => { delete (globalThis as any).WebAssembly })
    const s = await start(page, query)
    await expect.poll(() => s.opens.length, { timeout: 15_000 }).toBeGreaterThan(0)
    await expect(page.getByText('Attached', { exact: true })).toBeVisible()
    await expect.poll(size).toBe(await grid(page))
    console.log('GOT', query, 'opened at', s.opens.join(), 'grid', await grid(page), 'shared', await page.locator('[data-terminal]').count(), 'xterm', await page.locator('.xterm').count(), 'modules', await page.evaluate(() => (window as any).modules))
    expect(await page.locator('.xterm').count()).toBe(own ? 1 : 0)
    expect(s.opens).toHaveLength(1)
    if (!own) await expect.poll(() => page.locator('.tmux-xterm pre.sr-only').first().textContent()).toContain('READY$')
    await page.evaluate(() => (window as any).focusTerminal())
    await page.keyboard.type('echo "hé ü 日本"; printf "\\e[31mred\\e[0m \\e]8;;https://example.com\\e\\\\link\\e]8;;\\e\\\\\\n"; ls --color -la / | head -20')
    await page.keyboard.press('Enter')
    await expect.poll(pane).toContain('hé ü 日本')
    await page.keyboard.type('sleep 50'); await page.keyboard.press('Enter'); await page.keyboard.press('Control+c')
    await expect.poll(pane).toContain('^C')
    await page.keyboard.press('ArrowUp')
    await expect.poll(async () => pane().split('\n').filter((l) => l.includes('READY$ sleep 50')).length).toBe(2)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${pics}/${query}.png` })
    const back = await page.evaluate(() => getComputedStyle(document.querySelector('.tmux-xterm [data-terminal]') ?? document.querySelector('.tmux-xterm') as Element).backgroundColor)
    expect(back).toBe('rgb(20, 20, 20)')
    // Ctrl + wheel changes the letters, and tmux hears of the new grid.
    const font = page.getByLabel('Terminal font size in pixels'), was = Number(await font.textContent()), before = await grid(page)
    await page.locator('.tmux-xterm').hover(); await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control')
    await expect.poll(async () => Number(await font.textContent())).toBeGreaterThan(was)
    await expect.poll(() => grid(page)).not.toBe(before)
    await expect.poll(size).toBe(await grid(page))
    await page.setViewportSize({ width: 800, height: 480 })
    await page.waitForTimeout(800)
    await expect.poll(size).toBe(await grid(page))
    // tmux takes the wheel: it goes back through its own history.
    await page.keyboard.press('Control+u'); await page.keyboard.type('seq 200'); await page.keyboard.press('Enter')
    await expect.poll(pane).toContain('200')
    // The first turn only opens tmux's history.
    await page.locator('.tmux-xterm').hover(); for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(80) }
    await expect.poll(() => tmux('display', '-p', '#{pane_in_mode} #{scroll_position}')).toMatch(/^1 [1-9]/)
    await page.screenshot({ path: `${pics}/${query}-back.png` })
    expect(s.errors.filter((e) => !e.includes('no engine'))).toEqual([])
  })
}
// A pane that changes while the Ports tab hides it: the next client opens at the size it has then.
for (const [how, wait] of [['shown at once', 0], ['shown later', 1500]] as const) for (const query of ['dark', 'old']) {
  test(`hidden while the window changes, ${how}: ${query}`, async ({ page }) => {
    const s = await start(page, query)
    await expect.poll(() => s.opens.length, { timeout: 15_000 }).toBe(1)
    await expect.poll(size).toBe(await grid(page))
    const hide = (on: boolean) => page.evaluate((h) => { (document.querySelector('[data-iii-ui]') as HTMLElement).style.display = h ? 'none' : 'flex' }, on)
    await hide(true)
    await page.setViewportSize({ width: 760, height: 420 })
    await page.evaluate(() => (window as any).reconnect())
    await page.waitForTimeout(wait)
    expect(s.opens).toHaveLength(1)
    await hide(false)
    await expect.poll(() => s.opens.length, { timeout: 5_000 }).toBe(2)
    await page.waitForTimeout(800)
    console.log('AGAIN', query, how, s.opens.join(), 'grid', await grid(page))
    expect(s.opens[1]).toBe(await grid(page))
    expect(s.opens[1]).not.toBe(s.opens[0])
    // Nothing changed: it opens again without one.
    await page.evaluate(() => (window as any).reconnect())
    await expect.poll(() => s.opens.length, { timeout: 5_000 }).toBe(3)
    expect(s.opens[2]).toBe(s.opens[1])
  })
}
test.describe('on a phone', () => {
  test.use({ viewport: { width: 412, height: 780 }, hasTouch: true, isMobile: true })
  for (const query of ['dark', 'old', 'before']) test(`swipe: ${query}`, async ({ page, context }) => {
    const s = await start(page, query)
    await expect.poll(() => s.opens.length, { timeout: 15_000 }).toBeGreaterThan(0)
    await expect.poll(size).toBe(await grid(page))
    tmux('send-keys', 'seq 300', 'Enter')
    await expect.poll(pane).toContain('300')
    await page.waitForTimeout(300)
    const cdp = await context.newCDPSession(page)
    console.log('MOUSE', query, tmux('display', '-p', '#{client_flags} #{mouse_any_flag} #{mouse}'))
    await cdp.send('Input.synthesizeScrollGesture', { x: 200, y: 300, yDistance: 250, gestureSourceType: 'touch', speed: 600 })
    // The old xterm doesn't scroll by this gesture, neither before nor now: only told.
    if (query === 'dark') await expect.poll(() => tmux('display', '-p', '#{pane_in_mode} #{scroll_position}')).toMatch(/^1 [1-9]/)
    else await page.waitForTimeout(1500)
    console.log('SWIPED', query, tmux('display', '-p', '#{scroll_position}'))
    if (query === 'dark') { await page.touchscreen.tap(200, 200); await expect(page.locator('[data-terminal-keys]')).toBeVisible() }
    await page.screenshot({ path: `${pics}/phone-${query}.png` })
    expect(s.errors).toEqual([])
  })
})
