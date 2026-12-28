import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import { type AddressInfo, connect, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 } })
test.setTimeout(420_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
type Stack = Parameters<typeof openSession>[1]

/** The chat's folder, and the ide worker built from the commit. */
async function start(page: Page, stack: Stack, name: string) {
  mkdirSync(PICS, { recursive: true })
  page.setDefaultTimeout(15_000)
  const root = path.join(mkdtempSync('/tmp/n15-'), 'repo')
  mkdirSync(path.join(root, 'src'), { recursive: true })
  writeFileSync(path.join(root, 'README.md'), '# shared terminal demo\n')
  const log = openSync(path.join(PICS, `${name}-ide.log`), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], {
    cwd: path.dirname(root),
    stdio: ['ignore', log, log],
  })
  page.on('console', (m) => m.type() === 'error' && console.log('TRY page error', m.text().slice(0, 300)))
  await stack.invoke('session::patch-meta', { session_id: stack.ready.session.id, set: { fs_scope: { root } } })
  return { ide, root }
}

function steps(page: Page, name: string) {
  const failed: string[] = []
  const shot = async (title: string) => {
    await page.mouse.move(2, 2)
    await page.waitForTimeout(250) // hover controls fade
    await page.screenshot({ path: `${PICS}/${name}-${title}.png` })
  }
  const step = async (title: string, run: () => Promise<void>) => {
    try {
      await run()
      console.log('TRY OK', name, title)
    } catch (error) {
      failed.push(title)
      console.log('TRY FAILED', name, title, String((error as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/${name}-failed-${title}.png` }).catch(() => undefined)
      if (name === 'engine') {
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.keyboard.press('Escape')
        await page.keyboard.type(':qa!')
        await page.keyboard.press('Enter')
        // vim gives the keys back only once it has quit.
        await page.waitForTimeout(1_500)
        await page.keyboard.press('Control+KeyC')
      }
    }
  }
  const done = (ide: ChildProcess) => {
    ide.kill('SIGTERM')
    console.log('TRY failed steps', name, JSON.stringify(failed))
    expect(failed).toEqual([])
  }
  return { shot, step, done }
}

/* The engine draws on a canvas; beside it stands the same text for screen readers. */
const terminals = (page: Page) => page.locator('[data-terminal]:visible')
const text = (page: Page, at = 0) => terminals(page).nth(at).locator('pre.sr-only')
const shows = (page: Page, what: string | RegExp, at = 0) =>
  expect(text(page, at)).toContainText(what, { timeout: 20_000 })
async function run(page: Page, command: string, at = 0) {
  await terminals(page).nth(at).click({ position: { x: 30, y: 30 } })
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}
/** The chat on screen again: after a reload the console may start on a new one. */
async function pick(page: Page, stack: Stack) {
  const { id, title } = stack.ready.session
  const chat = page.locator(`[data-chat-session-id="${id}"]`)
  await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
  // It may come back by itself, with the sidebar folded away.
  const kept = await chat.first().waitFor({ state: 'attached', timeout: 8_000 }).then(() => true, () => false)
  console.log('TRY the chat stayed over the reload', kept)
  if (kept) return
  const row = page.getByRole('button', { name: `open ${title}`, exact: true })
  await row.getByText(title, { exact: true }).click({ position: { x: 4, y: 4 } })
  await expect(chat).toHaveAttribute('data-chat-session-hydrated', 'true')
}
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open terminals' }).getByRole('tab')
const button = (page: Page) => page.locator('[data-chat-page-button="ide-terminal"]')

test('engine: programs in the IDE terminal', async ({ page, stack }) => {
  const { ide, root } = await start(page, stack, 'engine')
  const { shot, step, done } = steps(page, 'engine')
  await openSession(page, stack)
  await expect(button(page)).toBeVisible({ timeout: 60_000 })
  await page.evaluate(() => {
    window.location.hash = '#/worker/ide'
  })
  await step('1 opens on Ghostty', async () => {
    await page.getByText(/A shell in/i).first().click({ timeout: 60_000 })
    await expect(text(page)).toContainText(/\$/, { timeout: 60_000 })
    // The IDE on its own has a folder of its own.
    await run(page, `cd ${root} && echo "ready: $TERM"`)
    await shows(page, 'ready: xterm')
    await expect(page.locator('.xterm')).toHaveCount(0)
  })
  await step('2 colours, wide characters, icons', async () => {
    await run(page, `clear; printf '\\033[31mred \\033[32mgreen \\033[34mblue\\033[0m  \\uf126 main  你好世界\\n'`)
    await shows(page, '你好世界')
    await shot('2-colours')
  })
  await step('3 vim, left with Ctrl+[', async () => {
    await run(page, 'vim README.md')
    await shows(page, '# shared terminal demo')
    await shows(page, '~')
    await page.keyboard.press('i')
    await shows(page, 'INSERT')
    await shot('3-vim')
    await page.keyboard.press('Control+BracketLeft')
    await expect(text(page)).not.toContainText('INSERT')
    await page.keyboard.type(':q!')
    await page.keyboard.press('Enter')
    await shows(page, /\$ *$/)
  })
  await step('3b vim keeps its screen when the panel is small for a moment', async () => {
    await run(page, 'vim README.md')
    await shows(page, '# shared terminal demo')
    const before = await text(page).textContent()
    await page.setViewportSize({ width: 1000, height: 600 })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(1_500)
    expect(await text(page).textContent()).toBe(before)
    // And draws anew for a size that stays.
    await page.setViewportSize({ width: 1100, height: 700 })
    await page.waitForTimeout(1_500)
    await shows(page, '# shared terminal demo')
    await shot('3b-smaller')
    await page.setViewportSize({ width: 1440, height: 900 })
    // Drawn anew for the old size: all of it but the message vim opened with.
    const screen = (from: string | null) => from?.replace('"README.md" 1L, 23B', '').replace(/ +/g, ' ')
    await expect.poll(async () => screen(await text(page).textContent())).toBe(screen(before))
    await page.keyboard.type(':q!')
    await page.keyboard.press('Enter')
    await shows(page, /\$ *$/)
  })
  await step('4 htop', async () => {
    await run(page, 'htop')
    await shows(page, 'PID')
    await shot('4-htop')
    await page.keyboard.press('q')
    await expect(text(page)).not.toContainText('PID')
  })
  await step('5 long output', async () => {
    await run(page, 'seq 1 200000; echo end-of-output')
    await expect(text(page)).toContainText(/end-of-output\s/, { timeout: 60_000 })
    await shows(page, '200000')
  })
  await step('6 a long line wraps, and resizing while printing', async () => {
    await run(page, `clear; printf 'A%.0s' $(seq 1 600); echo LINE-END`)
    await shows(page, 'LINE-END')
    await run(page, 'for i in $(seq 1 3000); do echo tick $i; done; echo resized-end')
    await page.setViewportSize({ width: 1000, height: 760 })
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(text(page)).toContainText(/resized-end\s/, { timeout: 60_000 })
    await run(page, 'clear; echo cols=$(tput cols)')
    await shows(page, /cols=\d+/)
    const cols = Number(/cols=(\d+)/.exec((await text(page).textContent()) ?? '')?.[1])
    console.log('TRY cols', cols)
    expect(cols).toBeGreaterThan(30)
  })
  await step('7 tmux', async () => {
    await run(page, 'tmux new -s demo')
    await shows(page, '[demo]')
    await run(page, 'echo inside-tmux')
    await shows(page, 'inside-tmux')
    await shot('7-tmux')
    await run(page, 'exit')
    await expect(text(page)).not.toContainText('[demo]')
  })
  await step('8 typing while scrolled up goes to the end', async () => {
    await run(page, 'clear; seq 1 500')
    // The output's end: the typed command has a 500 in it too.
    await shows(page, /499\s+500\s+\S/)
    await page.keyboard.press('Shift+PageUp')
    await page.keyboard.press('Shift+PageUp')
    await expect(text(page)).not.toContainText('500')
    await page.keyboard.type('echo typed')
    await shows(page, 'echo typed')
  })
  await step('9 Ctrl+` hides it from inside and shows it again', async () => {
    await terminals(page).first().click({ position: { x: 30, y: 30 } })
    await page.keyboard.press('Control+Backquote')
    await expect(terminals(page)).toHaveCount(0)
    await page.keyboard.press('Control+Backquote')
    await shows(page, 'echo typed')
  })
  done(ide)
})

test('button: the terminal of a chat', async ({ page, stack }) => {
  const { ide, root } = await start(page, stack, 'button')
  const { shot, step, done } = steps(page, 'button')
  await openSession(page, stack)
  await expect(button(page)).toBeVisible({ timeout: 60_000 })
  await step('1 opens the terminal alone, in the chat folder', async () => {
    await expect(button(page)).toHaveAttribute('aria-pressed', 'false')
    await button(page).click()
    await expect(text(page)).toContainText(/\$/, { timeout: 60_000 })
    await run(page, 'echo "in $PWD"; echo MARK-ONE')
    await shows(page, `in ${root}`)
    await expect(page.getByRole('heading', { name: 'IDE', level: 1 })).toHaveCount(0)
    await expect(button(page)).toHaveAttribute('aria-pressed', 'true')
    await shot('1-open')
  })
  await step('2 the split and new keys', async () => {
    await page.keyboard.press('Alt+Shift+Equal')
    await expect(terminals(page)).toHaveCount(2)
    await run(page, 'echo MARK-TWO', 1)
    await shows(page, 'MARK-TWO', 1)
    await shot('2-split')
    await page.keyboard.press('Control+Shift+Backquote')
    await expect(tabs(page)).toHaveCount(2)
    await expect(terminals(page)).toHaveCount(1)
    await expect(text(page)).toContainText(/\$/)
    await page.keyboard.press('Control+Alt+BracketLeft')
    await expect(terminals(page)).toHaveCount(2)
  })
  const allThere = async () => {
    await expect(terminals(page)).toHaveCount(2, { timeout: 30_000 })
    await shows(page, 'MARK-ONE', 0)
    await shows(page, 'MARK-TWO', 1)
    await expect(tabs(page)).toHaveCount(2)
  }
  await step('3 the button closes it, and it comes back as it was', async () => {
    await run(page, 'sleep 3 && echo KEPT-RUNNING', 1)
    await button(page).click()
    await expect(terminals(page)).toHaveCount(0)
    await expect(button(page)).toHaveAttribute('aria-pressed', 'false')
    await button(page).click()
    await allThere()
    // Opened on purpose: it has the keyboard, without a click into it.
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-terminal]') != null)).toBe(true)
    await shows(page, /KEPT-RUNNING\s+\S/, 1)
    await shot('3-back')
  })
  await step('4 the key works in the chat and in the terminal', async () => {
    await terminals(page).first().click({ position: { x: 30, y: 30 } })
    await page.keyboard.press('Control+Backquote')
    await expect(terminals(page)).toHaveCount(0)
    await page.locator('[data-lexical-editor]').first().click()
    await page.keyboard.press('Control+Backquote')
    await allThere()
  })
  await step('5 a reload brings them back', async () => {
    await page.reload()
    await pick(page, stack)
    await allThere()
    // What is typed next is meant for the chat.
    const taken = await page.evaluate(() => document.activeElement?.closest('[data-terminal]') != null)
    expect(taken, 'the terminal took the keyboard').toBe(false)
    await shot('5-reloaded')
  })
  await step('6 a second tab, hidden while it replays, is not damaged', async () => {
    await page.keyboard.press('Control+Alt+BracketRight')
    await tabs(page).nth(1).click()
    await expect(terminals(page)).toHaveCount(1)
    await run(page, "printf '\\033[2;10H%s\\n' 你好PLACED; for i in 1 2 3; do echo wide-你好-$i; done")
    await shows(page, 'wide-你好-3')
    await tabs(page).nth(0).click()
    await allThere()
    await page.reload()
    await pick(page, stack)
    await allThere()
    await tabs(page).nth(1).click()
    await shows(page, 'wide-你好-3')
    await shot('6-second-tab')
    await tabs(page).nth(0).click()
  })
  await step('7 the close key asks, and the last one takes the panel along', async () => {
    await terminals(page).nth(1).click({ position: { x: 30, y: 30 } })
    await page.keyboard.press('Alt+Shift+KeyX')
    await expect(terminals(page)).toHaveCount(1)
    for (let left = 2; left > 0; left--) {
      await terminals(page).first().click({ position: { x: 30, y: 30 } })
      await page.keyboard.press('Alt+Shift+KeyX')
      await page.getByRole('button', { name: 'Close terminal', exact: true }).last().click()
    }
    await expect(terminals(page)).toHaveCount(0)
    await expect(button(page)).toHaveAttribute('aria-pressed', 'false')
  })
  await step('8 on a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await button(page).click()
    await expect(text(page)).toContainText(/\$/, { timeout: 30_000 })
    await run(page, 'echo from-a-phone')
    await shows(page, 'from-a-phone')
    await shot('8-phone')
  })
  done(ide)
})

test.describe('without the service worker', () => {
  // It fetches the engine where `page.route` does not see it.
  test.use({ serviceWorkers: 'block' })
  test('fallback: the engine cannot load', async ({ page, stack }) => {
    await page.route('**/*.wasm', (route) => route.abort())
    const { ide } = await start(page, stack, 'fallback')
    const { shot, step, done } = steps(page, 'fallback')
    await openSession(page, stack)
    await expect(button(page)).toBeVisible({ timeout: 60_000 })
    await step('1 xterm stands in, in view, and works', async () => {
      await button(page).click()
      const screen = page.locator('.xterm-screen').first()
      await expect(screen).toBeInViewport({ timeout: 60_000, ratio: 0.5 })
      await screen.click({ position: { x: 30, y: 30 } })
      await page.keyboard.type('echo fallback-$((40+2))')
      await page.keyboard.press('Enter')
      await expect(page.locator('.xterm-rows').first()).toContainText('fallback-42')
      await shot('1-xterm')
    })
    await step('2 the key hides it from inside', async () => {
      await page.keyboard.press('Control+Backquote')
      await expect(page.locator('.xterm:visible')).toHaveCount(0)
    })
    done(ide)
  })
})

test('windows: one chat in two windows', async ({ page, stack }) => {
  const { ide } = await start(page, stack, 'windows')
  const { shot, step, done } = steps(page, 'windows')
  await openSession(page, stack)
  await expect(button(page)).toBeVisible({ timeout: 60_000 })
  const second = await page.context().newPage()
  second.setDefaultTimeout(15_000)
  await openSession(second, stack)
  await expect(button(second)).toBeVisible({ timeout: 60_000 })
  const other = steps(second, 'windows-second')
  await step('1 the second window asks and takes nothing', async () => {
    await page.bringToFront()
    // Every window of this browser has the focus, unlike a person's. What counts here is
    // that nobody has pressed anything in the second one for the last five seconds.
    await second.waitForTimeout(6_000)
    await button(page).click()
    await expect(text(page)).toContainText(/\$/, { timeout: 60_000 })
    await run(page, 'echo FIRST-WINDOW')
    await shows(page, 'FIRST-WINDOW')
    await expect(second.getByRole('button', { name: 'Show it here' })).toBeVisible({ timeout: 4_000 })
    await expect(terminals(second)).toHaveCount(0)
    await other.shot('1-asks')
    // Longer than the 10 s heartbeat, which failed when somebody had taken it over.
    await page.waitForTimeout(12_000)
    await run(page, 'echo STILL-MINE')
    await shows(page, 'STILL-MINE')
  })
  await step('2 it moves when asked, output and all', async () => {
    await second.bringToFront()
    await second.getByRole('button', { name: 'Show it here' }).click({ timeout: 30_000 })
    await shows(second, 'STILL-MINE')
    await run(second, 'echo SECOND-WINDOW')
    await shows(second, 'SECOND-WINDOW')
    await other.shot('2-moved')
    await expect(terminals(page)).toHaveCount(0)
    await shot('2-first-after')
  })
  await step('3 and back again', async () => {
    await page.bringToFront()
    await page.getByRole('button', { name: 'Show it here' }).click()
    await shows(page, 'SECOND-WINDOW')
    await run(page, 'echo BACK-IN-FIRST')
    await shows(page, 'BACK-IN-FIRST')
    await expect(second.getByRole('button', { name: 'Show it here' })).toBeVisible({ timeout: 20_000 })
  })
  done(ide)
})

test('http: a page from another device over plain http', async ({ page, stack }) => {
  // This machine's own address, as another device opens it: no localhost, no https.
  const local = new URL(stack.consoleUrl)
  const ip = Object.values(networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4')!.address
  const door = createServer((from) => {
    const to = connect(Number(local.port), '127.0.0.1')
    from.pipe(to).pipe(from)
    for (const end of [from, to]) end.on('error', () => { from.destroy(); to.destroy() })
  })
  await new Promise<void>((ready) => door.listen(0, ip, ready))
  const consoleUrl = Object.assign(new URL(stack.consoleUrl), { hostname: ip, port: String((door.address() as AddressInfo).port) }).href
  console.log('TRY opened at', consoleUrl)
  const { ide } = await start(page, stack, 'http')
  const { shot, step, done } = steps(page, 'http')
  await openSession(page, { ...stack, consoleUrl })
  await expect(button(page)).toBeVisible({ timeout: 60_000 })
  await step('1 the browser counts it as insecure, and the terminal opens and runs', async () => {
    expect(await page.evaluate(() => [isSecureContext, 'clipboard' in navigator, location.hostname])).toEqual([false, false, ip])
    await button(page).click()
    await expect(text(page)).toContainText(/\$/, { timeout: 60_000 })
    await run(page, 'echo OVER-HTTP')
    await shows(page, /OVER-HTTP\s+OVER-HTTP/)
    await shot('1-open')
  })
  await step('2 split', async () => {
    await page.keyboard.press('Alt+Shift+Equal')
    await expect(terminals(page)).toHaveCount(2)
    await run(page, 'echo SECOND', 1)
    await shows(page, 'SECOND', 1)
  })
  await step('3 a reload brings them back', async () => {
    await page.reload()
    await pick(page, stack)
    await expect(terminals(page)).toHaveCount(2, { timeout: 30_000 })
    await shows(page, 'OVER-HTTP', 0)
    await shot('3-reloaded')
  })
  await step('4 copies what is marked', async () => {
    const box = (await terminals(page).first().boundingBox())!
    // The output's line: the second one.
    await page.mouse.dblclick(box.x + 20, box.y + 36)
    await page.keyboard.press('Control+Shift+KeyC')
    await page.locator('[data-lexical-editor]').first().click()
    await page.keyboard.press('Control+KeyV')
    await expect(page.locator('[data-lexical-editor]').first()).toContainText(/OVER|HTTP|echo|runner/)
    await shot('4-copied')
  })
  done(ide)
  door.close()
})

/** What came over the page's socket: bytes and count per kind, since the last look. */
function wire(page: Page) {
  let kinds = new Map<string, [number, number]>()
  const names = new Map<string, string>()
  page.on('websocket', (ws) => {
    console.log('WIRE opened', new Date().toISOString().slice(17, 23), ws.url().slice(0, 60))
    ws.on('close', () => console.log('WIRE closed', new Date().toISOString().slice(17, 23)))
    ws.on('framesent', ({ payload }) => {
      try { const f = JSON.parse(String(payload)); if (f.type === 'invokefunction') { names.set(f.invocation_id, f.function_id); if (f.function_id === 'shell::pty::write') console.log('WIRE typed', new Date().toISOString().slice(17, 23), JSON.stringify(Buffer.from(f.data?.data ?? '', 'base64').toString()));
        if (/pty::(attach|open|detach)/.test(f.function_id)) console.log('WIRE sent', new Date().toISOString().slice(17, 23), f.function_id, 'after', f.data?.after_sequence) } } catch {}
    })
    ws.on('framereceived', ({ payload }) => {
      const text = String(payload); let kind = 'other'
      try { const f = JSON.parse(text); kind = f.type === 'invokefunction' ? `call ${String(f.function_id).replace(/::[0-9a-f-]{20,}.*/, '')}` : `${f.type} ${names.get(f.invocation_id) ?? ''}` } catch {}
      const [n, b] = kinds.get(kind) ?? [0, 0]; kinds.set(kind, [n + 1, b + text.length])
    })
  })
  return (title: string) => {
    console.log('WIRE', title, [...kinds].sort((a, b) => b[1][1] - a[1][1]).slice(0, 6).map(([k, [n, b]]) => `${k}: ${n}x ${Math.round(b / 1000)} KB`).join(' | '))
    kinds = new Map()
  }
}
test('slow: Ctrl+C after a flood of output on a slow line', async ({ page, stack }) => {
  // Everything to the page goes through here, at `rate` bytes a second.
  let rate = Infinity
  const door = createServer((from) => {
    const to = connect({ port: Number(new URL(stack.consoleUrl).port), host: '127.0.0.1', noDelay: true })
    from.setNoDelay(true)
    from.pipe(to)
    void (async () => {
      for await (const chunk of to) {
        if (rate !== Infinity) await new Promise((r) => setTimeout(r, (chunk.length / rate) * 1000))
        if (!from.write(chunk)) await new Promise((r) => from.once('drain', r))
      }
      from.end()
    })().catch(() => from.destroy())
    for (const end of [from, to]) end.on('error', () => { from.destroy(); to.destroy() })
  })
  await new Promise<void>((ready) => door.listen(0, '127.0.0.1', ready))
  const consoleUrl = Object.assign(new URL(stack.consoleUrl), { port: String((door.address() as AddressInfo).port) }).href
  const { ide } = await start(page, stack, 'slow')
  const { shot, step, done } = steps(page, 'slow')
  const old = process.env.TRY_OLD === '1'
  const look = wire(page)
  await openSession(page, { ...stack, consoleUrl })
  await expect(button(page)).toBeVisible({ timeout: 60_000 })
  await button(page).click()
  await expect(text(page)).toContainText(/\$/, { timeout: 60_000 })
  /** From Ctrl+C to the next command's output, in ms. */
  const stop = async () => {
    const from = Date.now()
    await page.keyboard.press('Control+KeyC')
    await page.keyboard.type('echo DO""NE')
    await page.keyboard.press('Enter')
    const there = await expect(text(page)).toContainText(/DONE/, { timeout: 90_000 }).then(() => true, () => false)
    return there ? Date.now() - from : Infinity
  }
  await step('1 a flood on a fast line is as fast as it was', async () => {
    const from = Date.now()
    await run(page, `clear; yes 'some output, sixty characters of it, again and again' | head -c 20000000; echo EN""D`)
    await expect(text(page)).toContainText(/END/, { timeout: 120_000 })
    look('fast')
    console.log('MEASURED', old ? 'old' : 'new', 'fast line, 20 MB in', Date.now() - from, 'ms')
  })
  await step('2 the line is slow, and Ctrl+C shows', async () => {
    // One click only: two in a row mark a word, and Ctrl+C would copy it.
    await page.waitForTimeout(1_000)
    rate = 100_000
    await run(page, `clear; yes 'some output, sixty characters of it, again and again' | head -c 30000000`)
    await page.waitForTimeout(6_000)
    look('slow, before Ctrl+C')
    const ms = await stop()
    look('slow, after Ctrl+C')
    console.log('MEASURED', old ? 'old' : 'new', '100 KB/s, from Ctrl+C to the next command:', ms, 'ms')
    await shot('2-stopped')
    if (!old) expect(ms).toBeLessThan(15_000)
  })
  rate = Infinity
  done(ide)
  door.close()
})

test('files: a path in the output opens in the IDE', async ({ page, stack }) => {
  const { ide, root } = await start(page, stack, 'files')
  writeFileSync(path.join(root, 'src', 'long.ts'), Array.from({ length: 80 }, (_, i) => `const line${i + 1} = ${i + 1}\n`).join(''))
  const { shot, step, done } = steps(page, 'files')
  await openSession(page, stack)
  await expect(button(page)).toBeVisible({ timeout: 60_000 })
  /** Where a line of the output is: rows of 19 px, 14 px from the top. */
  const at = async (row: number) => {
    const box = (await terminals(page).first().boundingBox())!
    return [box.x + 30, box.y + 14 + 19 * row] as const
  }
  await step('1 a file that is there opens at its line', async () => {
    await button(page).click()
    await expect(text(page)).toContainText(/\$/, { timeout: 60_000 })
    await run(page, `clear; printf '%s\\n' 'src/long.ts:60:7: error' 'src/gone.ts:1'`)
    await shows(page, /src\/gone\.ts:1\s+\S/)
    await page.mouse.move(...(await at(0)))
    await expect.poll(() => terminals(page).first().locator('canvas').evaluate((c) => c.style.cursor)).toBe('pointer')
    await shot('1-link')
    await page.mouse.click(...(await at(0)))
    await expect(page.getByRole('heading', { name: 'IDE', level: 1 })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('const line60 = 60').first()).toBeVisible({ timeout: 30_000 })
    await shot('1-opened')
  })
  await step('2 one that is not there is no link', async () => {
    // The file opened in a tab beside the terminal.
    await page.getByRole('tab', { name: 'Terminal' }).or(page.getByRole('button', { name: 'Terminal', exact: true })).first().click()
    await expect(terminals(page)).toHaveCount(1)
    await page.mouse.move(...(await at(1)))
    await page.waitForTimeout(1_500)
    expect(await terminals(page).first().locator('canvas').evaluate((c) => c.style.cursor)).not.toBe('pointer')
  })
  await step('3 a click on a path makes its terminal the active one', async () => {
    const slots = page.locator('[data-terminal-pane-id]:visible')
    await terminals(page).first().click({ position: { x: 200, y: 120 } })
    await page.keyboard.press('Alt+Shift+Equal')
    await expect(terminals(page)).toHaveCount(2)
    await expect(slots.nth(1)).toHaveClass(/focused/)
    // No file, a file: both are pressed on the terminal's own drawing.
    for (const row of [1, 0]) {
      await terminals(page).nth(1).click({ position: { x: 200, y: 60 } })
      await expect(slots.nth(1)).toHaveClass(/focused/)
      await page.mouse.click(...(await at(row)))
      if (row === 0) {
        // The click opens the file as well: back to the terminal's tab.
        await expect(page.getByRole('heading', { name: 'IDE', level: 1 })).toBeVisible({ timeout: 30_000 })
        await page.getByRole('tab', { name: 'Terminal' }).first().click()
      }
      await expect(slots.nth(0)).toHaveClass(/focused/)
    }
    await shot('3-active')
  })
  done(ide)
})

test('find: text in the terminal', async ({ page, stack }) => {
  const { ide } = await start(page, stack, 'find')
  const { shot, step, done } = steps(page, 'find')
  await openSession(page, stack)
  await expect(button(page)).toBeVisible({ timeout: 60_000 })
  const bar = page.getByRole('search', { name: 'Find in the terminal' })
  await step('1 finds the newest first, also far above', async () => {
    await button(page).click()
    await expect(text(page)).toContainText(/\$/, { timeout: 60_000 })
    await run(page, 'clear; for i in 1 2 3; do echo "need""le $i"; seq 1 200; done; echo all-printed')
    await expect(text(page)).toContainText(/all-printed\s/, { timeout: 30_000 })
    await page.keyboard.press('Control+Shift+KeyF')
    await expect(bar).toBeVisible()
    await page.keyboard.type('needle')
    await expect(bar).toContainText('3/3')
    await shows(page, 'needle 3')
    await shot('1-newest')
  })
  await step('2 steps through them', async () => {
    await page.keyboard.press('Shift+Enter')
    await expect(bar).toContainText('2/3')
    await shows(page, 'needle 2')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect(bar).toContainText('1/3')
    await shows(page, 'needle 1')
  })
  await step('3 says when there is nothing', async () => {
    await page.keyboard.type('zzz')
    await expect(bar).toContainText('0/0')
    await shot('3-none')
  })
  await step('4 Escape gives the keyboard back to the terminal', async () => {
    await page.keyboard.press('Escape')
    await expect(bar).toHaveCount(0)
    await page.keyboard.type('echo back-again')
    await page.keyboard.press('Enter')
    await shows(page, /back-again\s+back-again|back-again[\s\S]*back-again/)
  })
  done(ide)
})
