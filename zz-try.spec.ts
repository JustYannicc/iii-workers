import { mkdirSync } from 'node:fs'
import type { WebSocketRoute } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 } })
test.setTimeout(600_000)

const PICS = process.env.TRY_PICS as string

// The console in a real browser, in front of a real engine, session manager and harness. The browser's
// connection runs through this test, which counts what arrives and can cut it.
test('a running answer, and coming back after a break', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const wire = { bytes: 0, away: false, sockets: new Set<WebSocketRoute>() }
  await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
    if (wire.away) return void socket.close({ code: 1011, reason: 'away' })
    const server = socket.connectToServer()
    wire.sockets.add(socket)
    server.onMessage((data) => { wire.bytes += Buffer.byteLength(data); if (!wire.away) socket.send(data) })
    socket.onMessage((data) => { if (!wire.away) server.send(data) })
  })
  const leave = async () => { wire.away = true; for (const s of wire.sockets) await s.close({ code: 1011, reason: 'away' }).catch(() => undefined); wire.sockets.clear(); await page.waitForTimeout(500) }
  const back = () => { wire.away = false; wire.bytes = 0 }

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
  /** The heading a chat stands under in the list. */
  const under = (id: string) => page.evaluate((id) => {
    let heading = 'none'
    for (const e of document.querySelectorAll('.conversation-project-header, [data-conversation-id]')) {
      if (e.classList.contains('conversation-project-header')) heading = (e.textContent ?? '').trim()
      else if (e.getAttribute('data-conversation-id') === id) return heading
    }
    return 'not in the list'
  }, id)
  const project = async (name: string, color: string) => (await call('harness::projects::create', { name, color, folders: [] })).project.id as string

  await Promise.all(Array.from({ length: 60 }, (_, i) => chat(`Garden plan ${i + 1}`)))
  const moved = await chat('Tomatoes')
  const renamed = await chat('Beans')
  const gone = await chat('Weeds')
  await openSession(page, stack)
  const mine = stack.ready.session.id

  await step('1 A chat moved to another project while the console was offline', async () => {
    const first = await project('Kitchen', 'blue')
    const second = await project('Orchard', 'green')
    await call('harness::projects::assign', { session_ids: [moved], project: first })
    await expect.poll(() => under(moved), { timeout: 20_000 }).toBe('Kitchen')
    await leave()
    await call('harness::projects::assign', { session_ids: [moved], project: second })
    await page.waitForTimeout(500)
    back()
    const end = Date.now() + 15_000
    while (Date.now() < end && (await under(moved)) !== 'Orchard') await page.waitForTimeout(250)
    say('  after the break it stands under:', await under(moved))
    expect(await under(moved)).toBe('Orchard')
  })

  await step('2 Renamed, deleted and new chats after a break', async () => {
    await leave()
    await call('session::set-meta', { session_id: renamed, title: 'Renamed meanwhile' }).catch(() => call('session::patch-meta', { session_id: renamed, title: 'Renamed meanwhile' }))
    await call('session::delete', { session_id: gone })
    const made = await chat('Made meanwhile')
    back()
    await expect(row(renamed)).toContainText('Renamed meanwhile', { timeout: 15_000 })
    await expect(row(made)).toContainText('Made meanwhile', { timeout: 15_000 })
    await expect(page.locator(`[data-conversation-id="${gone}"]`)).toHaveCount(0, { timeout: 15_000 })
  })

  await step('3 A break in which nothing changed: what it costs', async () => {
    await page.waitForTimeout(2_000)
    await leave()
    back()
    await page.waitForTimeout(6_000)
    say('  bytes to the browser in the 6 s after it:', wire.bytes)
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

  await step('4 A running answer: right while it runs and at the end, and what it costs', async () => {
    const full = text(8_000)
    await page.waitForTimeout(1_500)
    wire.bytes = 0
    let halfway = false
    const steps = await write(full, { 50: async () => { const half = [...full].slice(0, 3_600).join(''); for (let i = 0; i < 40 && !halfway; i++) { halfway = await onScreen(half); if (!halfway) await page.waitForTimeout(100) } } })
    await expect.poll(() => onScreen(full), { timeout: 15_000 }).toBe(true)
    say(`  8,000 characters in ${steps} writes, bytes to the browser:`, wire.bytes, 'right halfway:', halfway)
    expect(halfway).toBe(true)
  })

  await step('5 The page is loaded again in the middle of an answer', async () => {
    const full = text(5_000)
    const steps = Math.ceil([...full].length / 48)
    const middle = Math.round((Math.round(steps / 2) / steps) * 100)
    let once = false
    await write(full, { [middle]: async () => { if (once) return; once = true; await openSession(page, stack) } })
    await expect.poll(() => onScreen(full), { timeout: 20_000 }).toBe(true)
  })

  await step('6 The answer ends while the connection is lost', async () => {
    const full = text(5_000)
    const steps = Math.ceil([...full].length / 48)
    const middle = Math.round((Math.round(steps / 2) / steps) * 100)
    let once = false
    await write(full, { [middle]: async () => { if (once) return; once = true; await leave() } })
    expect(await onScreen(full)).toBe(false)
    back()
    await expect.poll(() => onScreen(full), { timeout: 20_000 }).toBe(true)
  })

  await step('7 A short break in the middle of an answer', async () => {
    const full = text(5_000)
    const steps = Math.ceil([...full].length / 48)
    const pct = (i: number) => Math.round((i / steps) * 100)
    let off = false
    let on = false
    await write(full, {
      [pct(Math.round(steps * 0.4))]: async () => { if (!off) { off = true; await leave() } },
      [pct(Math.round(steps * 0.6))]: async () => { if (!on) { on = true; back() } },
    })
    await expect.poll(() => onScreen(full), { timeout: 20_000 }).toBe(true)
  })

  say(failed.length ? `${failed.length} FAILED` : 'ALL OK')
  expect(failed).toEqual([])
})
