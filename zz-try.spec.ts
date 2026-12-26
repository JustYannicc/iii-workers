import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)
const PICS = process.env.TRY_PICS as string
const say = (...w: unknown[]) => console.log('TRY', ...w.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))))
const LINE = 'It was counted in the morning, before anybody came in, and again at noon. '

const fill = async (invoke: (id: string, payload: Record<string, unknown>) => Promise<unknown>, session_id: string, turns: number, hit: (i: number) => boolean) => {
  let t = Date.now() - 90_000_000
  const user = (text: string) => ({ role: 'user', timestamp: (t += 1000), content: [{ type: 'text', text }] })
  const reply = (text: string) => ({ role: 'assistant', stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: (t += 1000), error_message: null, usage: null, content: [{ type: 'text', text }] })
  const all = Array.from({ length: turns }, (_, i) => [user(`Shelf ${i + 1}, please.`), reply(`Shelf ${i + 1} has ${i % 7} boxes.\n\n${LINE.repeat(3 + (i % 5))}\n\n${hit(i) ? 'One **lan**tern hangs there, a [lantern](https://example.com/lamp) of brass, and two [box](https://example.com/b)es.' : 'Nothing else.'}`)]).flat()
  for (let i = 0; i < all.length; i += 100) await invoke('session::append-many', { session_id, messages: all.slice(i, i + 100) })
}

test('the bar and the worker together', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const id = stack.ready.session.id
  await fill(stack.invoke, id, 120, (i) => i % 10 === 4)
  const raw = (await stack.invoke('session::find', { session_id: id, query: 'LANTERN', limit: 5 })) as { messages: { entry_id: string; elided?: boolean }[]; has_more: boolean; oldest_entry_id?: string }
  say('find', raw.messages.length, raw.has_more, raw.oldest_entry_id === raw.messages[0]?.entry_id, raw.messages[0])
  expect(raw.messages).toHaveLength(5); expect(raw.has_more).toBe(true)
  await openSession(page, stack)
  const bar = page.getByRole('search', { name: 'Find in chat' }); const count = bar.locator('[data-chat-find-count]')
  const active = () => page.evaluate(() => { const [r] = (CSS.highlights.get('chat-find-active') ?? []) as Iterable<Range>; const l = document.querySelector('[data-message-list]')?.getBoundingClientRect(); const b = r?.getBoundingClientRect(); return { text: r?.toString(), above: b && l ? Math.round(b.top - l.top) : null, below: b && l ? Math.round(l.bottom - b.bottom) : null, row: r?.startContainer.parentElement?.closest('[data-message-row]')?.textContent?.slice(0, 10) } })
  await page.getByLabel('message composer').first().click(); await page.keyboard.press('Control+f'); await page.keyboard.type('lantern')
  await expect(count).toHaveText('24 of 24', { timeout: 15_000 }).catch(() => undefined); say('count', await count.innerText())
  await expect(count).toContainText('of 24'); await expect(count).not.toContainText('+')
  await page.screenshot({ path: `${PICS}/together.png` })
  for (let i = 0; i < 12; i++) { await page.keyboard.press('Shift+Enter'); await page.waitForTimeout(500); const a = await active(); say(await count.innerText(), a); expect(a.text?.toLowerCase()).toBe('lantern'); expect(a.above).toBeGreaterThan(40); expect(a.below).toBeGreaterThan(20) }
  await bar.getByRole('textbox').fill('two boxes'); await expect(count).toContainText('of 12'); say('across a link', await count.innerText())
  await page.keyboard.press('Escape'); await expect(bar).toHaveCount(0)
})

test('how long a common letter takes in a very long chat', async ({ page, stack }) => {
  const id = stack.ready.session.id
  await fill(stack.invoke, id, 1500, (i) => i % 10 === 4)
  for (const query of ['e', 'lantern']) { const at = Date.now(); let before: string | undefined; let pages = 0; let n = 0; do { const p = (await stack.invoke('session::find', { session_id: id, query, ...(before ? { before_entry_id: before } : {}) })) as { messages: unknown[]; has_more: boolean; oldest_entry_id?: string }; pages++; n += p.messages.length; before = p.has_more ? p.oldest_entry_id : undefined } while (before); say('worker', query, `${Date.now() - at} ms`, pages, 'pages', n, 'messages') }
  await openSession(page, stack)
  await page.evaluate(() => { const w = window as unknown as { __long: number[] }; w.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__long.push(Math.round(e.duration)) }).observe({ type: 'longtask' }) })
  const count = page.locator('[data-chat-find-count]')
  await page.keyboard.press('Control+f')
  for (const text of ['e', 'lantern']) { const at = Date.now(); await page.getByRole('search', { name: 'Find in chat' }).getByRole('textbox').fill(text); await expect(count).toHaveText(/ of \d+$/, { timeout: 30_000 }); say('page', text, `${Date.now() - at} ms`, await count.innerText(), 'long tasks', await page.evaluate(() => { const w = window as unknown as { __long: number[] }; const l = w.__long; w.__long = []; return l.sort((a, b) => b - a).slice(0, 6) })) }
})
