import { mkdirSync, mkdtempSync } from 'node:fs'
import net from 'node:net'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 } })
test.setTimeout(600_000)

const PICS = process.env.TRY_PICS as string

// The console in a real browser, in front of a real engine, session manager and harness. The browser's
// connection runs through this test, which counts what arrives and can cut it.
// The stack stops itself a minute after it is ready, so each group of steps gets a stack of its own.
for (const only of ['3']) test(`a running answer, and coming back after a break, ${only}`, async ({ page, stack: given }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  // The browser reaches the console through this line only. It counts what arrives, and a break is a
  // real one: both ends are gone and nobody gets through until `back`.
  const wire = { bytes: 0, by: new Map<string, number>(), away: false, sockets: new Set<net.Socket>(), loseAnswerTo: '', lost: 0 }
  const to = new URL(given.consoleUrl)
  const cut = () => { wire.away = true; for (const s of wire.sockets) s.destroy(); wire.sockets.clear() }
  const line = net.createServer((browser) => {
    if (wire.away) return void browser.destroy()
    const ade = net.connect(Number(to.port), to.hostname)
    wire.sockets.add(browser).add(ade)
    browser.on('data', (data) => ade.write(data))
    ade.on('data', (data) => {
      wire.bytes += data.length
      if (wire.loseAnswerTo && data.includes('"invocationresult"') && data.includes(`"${wire.loseAnswerTo}"`)) {
        // The engine has answered; the page never hears it.
        wire.loseAnswerTo = ''
        wire.lost += 1
        cut()
        return
      }
      const id = data.includes('session') ? /"function_id":"([^"]*session[^"]*)"/.exec(data.toString('latin1'))?.[1] : undefined
      if (id) { const name = id.replace(/_live_\d+.*|::[0-9a-f-]{8,}.*$/, ''); wire.by.set(name, (wire.by.get(name) ?? 0) + data.length) }
      browser.write(data)
    })
    for (const end of [browser, ade]) for (const event of ['error', 'close'] as const) end.on(event, () => { browser.destroy(); ade.destroy(); wire.sockets.delete(browser); wire.sockets.delete(ade) })
  })
  await new Promise<void>((done) => line.listen(0, '127.0.0.1', done))
  const stack = { ...given, consoleUrl: `http://127.0.0.1:${(line.address() as net.AddressInfo).port}` }
  /** Roughly: a piece of the stream counts for the first chat function in it. */
  const chats = () => [...wire.by].reduce((sum, [, n]) => sum + n, 0)
  const most = () => [...wire.by].sort((a, b) => b[1] - a[1]).slice(0, 8)
  const leave = async () => { await mark(); cut(); await page.waitForTimeout(500) }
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
    if (!only.includes(name[0] as string)) return
    try { await run(); say('OK', name) } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 700))
    }
    await page.screenshot({ path: `${PICS}/${name.slice(0, 1)}.png` }).catch(() => undefined)
  }
  // What the page is sent as answers, by the function it asked: exact, unlike the line's count.
  const answers = new Map<string, { times: number; bytes: number }>()
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
    const frame = String(payload)
    if (!frame.includes('"invocationresult"')) return
    const id = (JSON.parse(frame) as { type?: string; function_id?: string }).function_id ?? '?'
    const was = answers.get(id) ?? { times: 0, bytes: 0 }
    answers.set(id, { times: was.times + 1, bytes: was.bytes + Buffer.byteLength(frame) })
  }))
  const chatAnswers = () => [...answers].filter(([id]) => id.startsWith('session::')).map(([id, a]) => `${id} ${a.times}x ${a.bytes}`)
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

  await Promise.all(Array.from({ length: 150 }, (_, i) => chat(`Garden plan ${i + 1}`)))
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
    say(' ', await settle())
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
    say(' ', await settle())
    await top()
    await expect(row(renamed)).toContainText('Renamed meanwhile', { timeout: 15_000 })
    await expect(row(made)).toContainText('Made meanwhile', { timeout: 15_000 })
    await expect(page.locator(`[data-conversation-id="${gone}"]`)).toHaveCount(0, { timeout: 15_000 })
  })

  await step('3 A break in which nothing changed: what it costs', async () => {
    await page.waitForTimeout(3_000)
    say('  answers about chats while it opened:', chatAnswers())
    await leave()
    answers.clear()
    back()
    say(' ', await settle())
    await page.waitForTimeout(3_000)
    say('  answers about chats after it:', chatAnswers())
    answers.clear()
    await leave()
    await call('session::set-meta', { session_id: renamed, title: 'Renamed meanwhile' }).catch(() => call('session::patch-meta', { session_id: renamed, title: 'Renamed meanwhile' }))
    back()
    say(' ', await settle())
    await page.waitForTimeout(3_000)
    say('  and after one in which one chat changed:', chatAnswers())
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
      await page.waitForTimeout(40)
      await at?.[Math.round((i / steps) * 100)]?.()
    }
    return steps
  }
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
  const onScreen = async (part: string) => flat(await page.locator(`[data-chat-session-id="${mine}"]`).innerText()).includes(flat(part))

  await step('4 A running answer: right while it runs and at the end, and what it costs', async () => {
    const full = text(8_000)
    await page.waitForTimeout(1_500)
    wire.by.clear()
    let halfway = false
    const steps = await write(full, { 50: async () => { const half = [...full].slice(0, 3_600).join(''); for (let i = 0; i < 40 && !halfway; i++) { halfway = await onScreen(half); if (!halfway) await page.waitForTimeout(100) } } })
    await expect.poll(() => onScreen(full), { timeout: 15_000 }).toBe(true)
    say(`  8,000 characters in ${steps} writes, bytes of chats:`, chats(), most(), 'right halfway:', halfway)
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
    say(' ', await settle())
    await expect.poll(() => onScreen(full), { timeout: 20_000 }).toBe(true)
  })

  await step('7 A blink of the connection in the middle of an answer, three times', async () => {
    for (let n = 0; n < 3; n++) {
      const full = text(5_000)
      const steps = Math.ceil([...full].length / 48)
      const middle = Math.round((Math.round(steps * 0.4) / steps) * 100)
      let once = false
      await write(full, { [middle]: async () => { if (once) return; once = true; await mark(); cut(); wire.away = false } })
      say(' ', await settle())
      await expect.poll(() => onScreen(full), { timeout: 20_000 }).toBe(true)
    }
  })

  line.close()
  say(failed.length ? `${failed.length} FAILED` : 'ALL OK')
  expect(failed).toEqual([])
})
