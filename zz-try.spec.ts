import { mkdirSync, mkdtempSync } from 'node:fs'
import type { WebSocketRoute } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 } })
test.setTimeout(600_000)

const PICS = process.env.TRY_PICS as string

// The console in a real browser, in front of a real engine, session manager and harness. The browser's
// connection runs through this test, which counts what arrives and can cut it.
test('coming back after a break without loading the page again', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  // What arrives, by the function it belongs to: the traces beside the chat are far more than the chat.
  const wire = { by: new Map<string, number>(), away: false, sockets: new Set<WebSocketRoute>(), loseAnswerTo: '', lost: 0 }
  const count = (data: string | Buffer) => {
    const id = /"function_id":"([^"]+)"/.exec(String(data).slice(0, 4_000))?.[1] ?? 'other'
    const name = id.replace(/^(?:user::|iii::)?/, '').replace(/_live_\d+.*|::[0-9a-f-]{8,}.*$/, '')
    wire.by.set(name, (wire.by.get(name) ?? 0) + Buffer.byteLength(data))
  }
  /** Bytes that carry chats: reads of the session manager and its events. */
  const chats = () => [...wire.by].filter(([id]) => id.includes('session')).reduce((sum, [, n]) => sum + n, 0)
  const most = () => [...wire.by].filter(([id]) => id.includes('session')).sort((a, b) => b[1] - a[1]).slice(0, 8)
  await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
    if (wire.away) return void socket.close({ code: 1011, reason: 'away' })
    const server = socket.connectToServer()
    wire.sockets.add(socket).add(server)
    server.onMessage((data) => {
      count(data)
      if (wire.away) return
      const text = String(data)
      if (wire.loseAnswerTo && text.includes('"invocationresult"') && text.includes(`"${wire.loseAnswerTo}"`)) {
        // The engine has answered; the page never hears it.
        wire.loseAnswerTo = ''
        wire.lost += 1
        void leave()
        return
      }
      socket.send(data)
    })
    socket.onMessage((data) => { if (!wire.away) server.send(data) })
  })
  const leave = async () => { await mark(); wire.away = true; for (const s of wire.sockets) await s.close({ code: 1011, reason: 'away' }).catch(() => undefined); wire.sockets.clear(); await page.waitForTimeout(500) }
  const back = () => { wire.away = false; wire.by.clear() }

  /** The console reloads the page after a break of a second or more: then the chat is opened again. */
  const mark = () => page.evaluate(() => { (window as { __before?: boolean }).__before = true })
  const settle = async () => {
    // Two quiet seconds on the same page, or a new page.
    for (let i = 0, quiet = 0; i < 120; i++) {
      const now = await page.evaluate(() => ((window as { __before?: boolean }).__before !== true ? 'new' : document.querySelector('[data-engine-overlay]') ? 'covered' : 'same')).catch(() => 'new')
      if (now === 'new') {
        await openSession(page, stack)
        return 'the page was loaded again'
      }
      quiet = now === 'same' ? quiet + 1 : 0
      if (quiet === 8) return 'the page stayed'
      await page.waitForTimeout(250)
    }
    return 'it never came back'
  }

  const call = async (id: string, payload: Record<string, unknown>) => (await stack.invoke(id, payload)) as Record<string, any>
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try { await run(); say('OK', name) } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 700))
    }
    await page.screenshot({ path: `${PICS}/${name.slice(0, 1)}.png` }).catch(() => undefined)
  }
  const isNew = await call('session::changes', {}).then(() => true, () => false)
  say('this session manager knows session::changes:', isNew)

  const chat = async (title: string) => {
    const { session_id } = await call('session::create', { title, metadata: { title_source: 'user' } })
    await call('session::append', { session_id, message: { role: 'user', content: [{ type: 'text', text: 'When do we plant?' }], timestamp: Date.now() } })
    return session_id as string
  }
  const row = (id: string) => page.locator(`[data-conversation-id="${id}"]`).first()
  /** The list draws only the rows on show, and scrolls to the open chat. */
  const top = () => page.evaluate(() => {
    for (let e = document.querySelector('[data-conversation-id]')?.parentElement; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 4) e.scrollTop = 0
  })
  /** The heading a chat stands under in the list. */
  const under = (id: string) => page.evaluate((id) => {
    let heading = 'none'
    for (const e of document.querySelectorAll('.conversation-project-header, [data-conversation-id]')) {
      if (e.classList.contains('conversation-project-header')) heading = (e.textContent ?? '').trim()
      else if (e.getAttribute('data-conversation-id') === id) return heading
    }
    return 'not in the list'
  }, id)
  const project = async (name: string, color: string) => (await call('harness::projects::create', { name, color, folders: [mkdtempSync('/tmp/garden-')] })).project.id as string

  await Promise.all(Array.from({ length: 12 }, (_, i) => chat(`Garden plan ${i + 1}`)))
  const moved = await chat('Tomatoes')
  const renamed = await chat('Beans')
  const gone = await chat('Weeds')
  await page.addInitScript(() => { localStorage.setItem('iii-chat-grouping-chosen', '1'); localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user'], grouping: 'project', sort: 'activity' })) })
  await openSession(page, stack)
  const mine = stack.ready.session.id

  await step('1 A chat moved to another project while the console was offline', async () => {
    const first = await project('Kitchen', 'blue')
    const second = await project('Orchard', 'green')
    await call('harness::projects::assign', { session_ids: [moved], project: first })
    await expect.poll(async () => { await top(); return under(moved) }, { timeout: 20_000 }).toBe('Kitchen')
    await leave()
    await call('harness::projects::assign', { session_ids: [moved], project: second })
    await page.waitForTimeout(500)
    back()
    { const how = await settle(); say(' ', how); expect(how).toBe('the page stayed') }
    const end = Date.now() + 15_000
    while (Date.now() < end && (await under(moved)) !== 'Orchard') { await top(); await page.waitForTimeout(250) }
    say('  after the break it stands under:', await under(moved))
    expect(await under(moved)).toBe('Orchard')
  })

  await step('2 Renamed, deleted and new chats after a break', async () => {
    await leave()
    await call('session::set-meta', { session_id: renamed, title: 'Renamed meanwhile' }).catch(() => call('session::patch-meta', { session_id: renamed, title: 'Renamed meanwhile' }))
    await call('session::delete', { session_id: gone })
    const made = await chat('Made meanwhile')
    back()
    { const how = await settle(); say(' ', how); expect(how).toBe('the page stayed') }
    await top()
    await expect(row(renamed)).toContainText('Renamed meanwhile', { timeout: 15_000 })
    await expect(row(made)).toContainText('Made meanwhile', { timeout: 15_000 })
    await expect(page.locator(`[data-conversation-id="${gone}"]`)).toHaveCount(0, { timeout: 15_000 })
  })

  await step('3 A break in which nothing changed: what it costs', async () => {
    await page.waitForTimeout(2_000)
    await leave()
    back()
    { const how = await settle(); say(' ', how); expect(how).toBe('the page stayed') }
    await page.waitForTimeout(3_000)
    say('  bytes of chats until a few seconds after it:', chats(), most())
    await top()
    await expect(row(renamed)).toContainText('Renamed meanwhile')
  })

  // A made-up answer, written as the harness writes one.
  const words = 'the gardener looks at the plan and says which bed gets water first 👋🏽 then the tomatoes follow while the beans can wait'.split(' ')
  let seed = 7
  const text = (length: number) => { let s = ''; while (s.length < length) { seed = (seed * 48271) % 2147483647; s += `${words[seed % words.length]} ` } return s.trim() }
  const write = async (full: string, at?: Record<number, () => Promise<void>>) => {
    const parts = [...full]
    const { entry_id } = await call('session::append', { session_id: mine, message: { role: 'assistant', content: [], stop_reason: 'end', streaming: true, model: 'made-up', provider: 'made-up', timestamp: Date.now() }, origin: { turn_id: `t_${seed}` } })
    const steps = Math.ceil(parts.length / 48)
    for (let i = 1; i <= steps; i++) {
      const done = i === steps
      await call('session::update-message', { session_id: mine, entry_id, content: [{ type: 'text', text: parts.slice(0, i * 48).join('') }], ...(done ? { stop_reason: 'end' } : { streaming: true }), origin: { turn_id: `t_${seed}` } })
      await page.waitForTimeout(60)
      await at?.[Math.round((i / steps) * 100)]?.()
    }
    return steps
  }
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
  const onScreen = async (part: string) => flat(await page.locator(`[data-chat-session-id="${mine}"]`).innerText()).includes(flat(part))

  await step('4 Written text, a file, the place in the chat and an open dialog stay', async () => {
    await write(text(9_000))
    const box = page.locator('[data-chat-composer] [contenteditable=true], [data-chat-composer] textarea, [contenteditable=true][role=textbox], textarea').last()
    await box.click()
    await page.keyboard.type('Half a thought about the beans')
    await page.locator('input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('beds and paths') })
    await expect(page.getByText('plan.txt').first()).toBeVisible({ timeout: 10_000 })
    // A place in the middle of the chat.
    const place = () => page.evaluate((id) => {
      let e = document.querySelector(`[data-chat-session-id="${id}"] .chat-message-stack`) as HTMLElement | null
      while (e && !(e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement
      return e ? Math.round(e.scrollTop) : -1
    }, mine)
    await page.evaluate((id) => {
      let e = document.querySelector(`[data-chat-session-id="${id}"] .chat-message-stack`) as HTMLElement | null
      while (e && !(e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement
      if (e) e.scrollTop = Math.round(e.scrollHeight / 3)
    }, mine)
    await page.waitForTimeout(700)
    const before = await place()
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('dialog').first()).toBeVisible({ timeout: 5_000 })
    await leave()
    await page.waitForTimeout(3_000)
    await page.screenshot({ path: `${PICS}/4-away.png` })
    back()
    { const how = await settle(); say(' ', how); expect(how).toBe('the page stayed') }
    await page.waitForTimeout(2_500)
    await page.screenshot({ path: `${PICS}/4-back.png` })
    const dialog = await page.getByRole('dialog').first().isVisible()
    await page.keyboard.press('Escape')
    const after = await place()
    const words = await page.getByText('Half a thought about the beans').count()
    const file = await page.getByText('plan.txt').count()
    say('  dialog open:', dialog, 'place before and after:', [before, after], 'text:', words, 'file:', file)
    expect(words).toBeGreaterThan(0)
    expect(file).toBeGreaterThan(0)
    expect(dialog).toBe(true)
    expect(before).toBeGreaterThan(0)
    expect(Math.abs(after - before)).toBeLessThan(40)
  })

  await step('5 A worker page beside the chat reads again', async () => {
    const other = await page.context().newPage()
    const wire2 = { away: false, sockets: new Set<WebSocketRoute>() }
    await other.routeWebSocket(/\/ws(\?|$)/, (socket) => {
      if (wire2.away) return void socket.close({ code: 1011, reason: 'away' })
      const server = socket.connectToServer()
      wire2.sockets.add(socket).add(server)
      server.onMessage((data) => { if (!wire2.away) socket.send(data) })
      socket.onMessage((data) => { if (!wire2.away) server.send(data) })
    })
    await call('state::set', { scope: 'garden', key: 'before', value: { bed: 1 } })
    await other.goto(`${stack.consoleUrl}/#/worker/state`)
    await expect(other.getByText('garden').first()).toBeVisible({ timeout: 40_000 })
    await other.evaluate(() => { (window as { __before?: boolean }).__before = true })
    wire2.away = true
    for (const s of wire2.sockets) await s.close({ code: 1011, reason: 'away' }).catch(() => undefined)
    wire2.sockets.clear()
    await call('state::set', { scope: 'orchard', key: 'meanwhile', value: { trees: 3 } })
    await other.waitForTimeout(2_500)
    wire2.away = false
    const seen = await other.getByText('orchard').first().waitFor({ timeout: 20_000 }).then(() => true, () => false)
    const stayed = await other.evaluate(() => (window as { __before?: boolean }).__before === true)
    await other.screenshot({ path: `${PICS}/5-state.png` })
    say('  new scope shown:', seen, 'page stayed:', stayed)
    await other.close()
    expect(seen).toBe(true)
  })

  await step('6 The answer ends while the connection is lost', async () => {
    const full = text(5_000)
    const steps = Math.ceil([...full].length / 48)
    const middle = Math.round((Math.round(steps / 2) / steps) * 100)
    let once = false
    await write(full, { [middle]: async () => { if (once) return; once = true; await leave() } })
    expect(await onScreen(full)).toBe(false)
    back()
    { const how = await settle(); say(' ', how); expect(how).toBe('the page stayed') }
    await expect.poll(() => onScreen(full), { timeout: 20_000 }).toBe(true)
  })

  await step('7 A blink of the connection in the middle of an answer, three times', async () => {
    for (let n = 0; n < 3; n++) {
      const full = text(5_000)
      const steps = Math.ceil([...full].length / 48)
      const middle = Math.round((Math.round(steps * 0.4) / steps) * 100)
      let once = false
      await write(full, { [middle]: async () => { if (once) return; once = true; await mark(); for (const s of wire.sockets) await s.close({ code: 1011, reason: 'blink' }).catch(() => undefined); wire.sockets.clear() } })
      { const how = await settle(); say(' ', how); expect(how).toBe('the page stayed') }
      await expect.poll(() => onScreen(full), { timeout: 20_000 }).toBe(true)
    }
  })

  await step('8 The break comes right after Enter, and takes the answer to the send with it', async () => {
    const said = stack.ready.message
    const box = page.locator('[contenteditable=true][role=textbox], [contenteditable=true]').last()
    await box.click()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(said)
    const mineOf = async () => ((await call('session::messages', { session_id: mine })).messages as { message?: { role?: string; content?: { text?: string }[] } }[]).filter((entry) => entry.message?.role === 'user' && entry.message.content?.some((part) => part.text?.includes(said))).length
    const before = await mineOf()
    wire.loseAnswerTo = 'harness::send'
    await page.keyboard.press('Enter')
    await expect.poll(() => wire.lost, { timeout: 15_000 }).toBe(1)
    await page.waitForTimeout(2_500)
    back()
    say(' ', await settle())
    await page.waitForTimeout(13_000)
    const after = await mineOf()
    const composer = (await box.innerText()).trim()
    say('  messages written:', after - before, 'left in the box:', composer)
    expect(after - before).toBe(1)
    expect(composer).not.toContain(said)
  })

  say(failed.length ? `${failed.length} FAILED` : 'ALL OK')
  expect(failed).toEqual([])
})
