import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const WHAT = process.env.WHAT
const TITLES = ['Prune the old pear trees', 'Translate the picking guide', 'Compare two weather services', 'Check the harbor lights', 'Fix the mooring calculator']
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
test.use({ scenario: 'streamed-text', viewport: { width: 1280, height: 800 }, actionTimeout: 10_000, colorScheme: 'dark' })

const open = (page: Page) => page.locator('[data-chat-session-id]').first().getAttribute('data-chat-session-id')
const row = (page: Page, id: string) => page.locator(`[data-conversation-id="${id}"]`).first()
const picture = (page: Page, name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
async function chats(page: Page, stack: HarnessStack): Promise<string[]> {
  mkdirSync(PICS, { recursive: true })
  for (const [i, title] of TITLES.entries()) {
    await stack.invoke('session::ensure', { session_id: `t-${i}`, title, metadata: { surface: 'console', title_manual: true } })
    await stack.invoke('session::append', { session_id: `t-${i}`, message: { role: 'user', content: [{ type: 'text', text: title }], timestamp: Date.now() } })
  }
  await openSession(page, stack)
  await expect(row(page, 't-0')).toBeVisible()
  const ids = await page.locator('[data-conversation-id]').evaluateAll((l) => l.map((r) => (r as HTMLElement).dataset.conversationId as string))
  console.log('TRY the list', JSON.stringify(ids))
  return ids
}
const at = (page: Page, id: string, why: string) => expect.poll(() => open(page), { message: why, timeout: 5_000 }).toBe(id)

test.describe('keys', () => {
  test.skip(WHAT !== 'keys')
  test('elsewhere than on a Mac', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[0]).click()
    await at(page, list[0], 'the first')
    await page.getByLabel('message composer').click()
    await page.keyboard.type('half a sentence')
    await page.keyboard.press('Control+Shift+BracketRight')
    await at(page, list[1], 'next, while typing')
    await page.keyboard.press('Control+Shift+BracketRight')
    await at(page, list[2], 'next again')
    await page.keyboard.press('Control+Shift+BracketLeft')
    await at(page, list[1], 'previous')
    await page.keyboard.press('Alt+Shift+Digit4')
    await at(page, list[3], 'chat 4')
    await page.keyboard.press('Alt+Shift+Digit9')
    await page.waitForTimeout(500)
    await at(page, list[3], 'chat 9 is not there')
    await page.keyboard.press('Alt+Shift+Digit1')
    await at(page, list[0], 'chat 1')
    await expect(page.getByLabel('message composer')).toContainText('half a sentence')
    await page.keyboard.press('Control+Shift+BracketLeft')
    await at(page, list[list.length - 1], 'round from the first')
  })
  test('not behind the palette, and in the sheet', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await page.keyboard.press('Control+K')
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Control+Shift+BracketRight')
    await page.keyboard.type('next chat')
    await page.waitForTimeout(500)
    await picture(page, 'keys-palette')
    await at(page, list[1], 'nothing moved behind the palette')
    await page.getByText('The one below in the chat list').click()
    await at(page, list[2], 'the row of the palette')
    await page.keyboard.press('Control+/')
    await expect(page.getByText('Go to chat 1–9')).toBeVisible()
    await picture(page, 'keys-sheet')
  })
  test.describe('on a Mac', () => {
    test.use({ userAgent: MAC })
    test('its own keys', async ({ page, stack }) => {
      const list = await chats(page, stack)
      await row(page, list[0]).click()
      await at(page, list[0], 'the first')
      await page.keyboard.press('Control+Meta+BracketRight')
      await at(page, list[1], 'next')
      await page.keyboard.press('Control+Shift+Digit3')
      await at(page, list[2], 'chat 3')
      await page.keyboard.press('Meta+/')
      await expect(page.getByText('Go to chat 1–9')).toBeVisible()
      await picture(page, 'keys-sheet-mac')
    })
  })
  test('in a narrow pane, by the order its list had', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await page.setViewportSize({ width: 520, height: 800 })
    await page.waitForTimeout(500)
    if (!(await row(page, list[1]).isVisible())) await page.getByRole('button', { name: /show chats/i }).first().click()
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await page.keyboard.press('Control+Shift+BracketRight')
    await at(page, list[2], 'the next of the list')
    await picture(page, 'keys-narrow')
  })
})

test.describe('archive', () => {
  test.skip(WHAT !== 'archive')
  const away = async (page: Page, id: string) => {
    // Where the engine can settle, the row's button does that, and Archive is in its menu.
    await row(page, id).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^Archive/ }).click()
  }
  const archived = async (stack: HarnessStack, id: string) => {
    const got = (await stack.invoke('session::get', { session_id: id })) as { meta: { metadata?: Record<string, unknown> } }
    return got.meta.metadata?.archived_at !== undefined
  }
  test('the open chat: on to the next, and undone', async ({ page, stack }) => {
    const list = (await chats(page, stack)).filter((id) => id.startsWith('t-'))
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await picture(page, 'archive-1-before')
    await away(page, list[1])
    await at(page, list[2], 'the next one is open')
    expect(await archived(stack, list[1])).toBe(true)
    await picture(page, 'archive-2-after')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(row(page, list[1])).toBeVisible()
    await expect.poll(() => archived(stack, list[1])).toBe(false)
    await at(page, list[2], 'the pane stays where it went')
    await away(page, list[0])
    await expect.poll(() => archived(stack, list[0])).toBe(true)
    await at(page, list[2], 'another one was archived: it stays')
  })
  test('undone at once it stays, and the last goes round', async ({ page, stack }) => {
    const list = await chats(page, stack)
    const last = list[list.length - 1]
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await away(page, list[1])
    await page.getByRole('button', { name: 'Undo' }).click()
    await page.waitForTimeout(1_500)
    console.log('TRY undone at once', await open(page), await archived(stack, list[1]))
    expect(await archived(stack, list[1])).toBe(false)
    await row(page, last).click()
    await at(page, last, 'the last')
    await away(page, last)
    await at(page, list[0], 'round to the first')
  })
})

test.describe('several', () => {
  test.skip(WHAT !== 'several')
  const picked = (page: Page) => page.locator('[data-selected]').evaluateAll((l) => l.map((r) => (r as HTMLElement).dataset.conversationId))
  test('picked, pinned together and undone', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[0]).click()
    await at(page, list[0], 'the first')
    await row(page, list[2]).click({ modifiers: ['Control'] })
    await row(page, list[3]).click({ modifiers: ['Shift'] })
    expect(await picked(page)).toEqual([list[0], list[2], list[3]])
    await at(page, list[0], 'none of them opened')
    await row(page, list[2]).click({ button: 'right' })
    await expect(page.getByText('3 chats selected', { exact: true })).toBeVisible()
    await picture(page, 'several-menu')
    await page.getByRole('menuitem', { name: 'Pin (3)' }).click()
    await expect(page.getByText('3 chats pinned', { exact: true })).toBeVisible()
    expect(await picked(page)).toEqual([])
    await picture(page, 'several-pinned')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('[data-pinned]')).toHaveCount(0)
  })
  test('archived together: one move, past all that went', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[0]).click()
    await at(page, list[0], 'the first')
    await row(page, list[1]).click({ modifiers: ['Shift'] })
    await row(page, list[1]).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Archive (2)' }).click()
    await at(page, list[2], 'the one after them')
    await expect(page.getByText('2 chats archived', { exact: true })).toBeVisible()
    await picture(page, 'several-archived')
    await row(page, list[3]).click({ modifiers: ['Control'] })
    await page.keyboard.press('Escape')
    expect(await picked(page)).toEqual([])
  })
})

test.describe('archive and pin by key', () => {
  test.skip(WHAT !== 'pinkeys')
  test('from the composer, and shown in the menu', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[2]).click()
    await at(page, list[2], 'the third')
    await page.getByLabel('message composer').click()
    await page.keyboard.type('still here')
    await page.keyboard.press('Alt+Shift+P')
    await expect(page.locator(`[data-conversation-id="${list[2]}"][data-pinned]`)).toHaveCount(1)
    await expect(page.getByLabel('message composer')).toHaveText('still here')
    await row(page, list[2]).click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: /^Unpin/ })).toContainText('alt+shift+P')
    await picture(page, 'pinkeys-menu')
    await page.keyboard.press('Escape')
    await page.getByLabel('message composer').click()
    await page.keyboard.press('Alt+Shift+P')
    await expect(page.locator('[data-pinned]')).toHaveCount(0)
    await page.keyboard.press('Alt+Shift+S')
    await at(page, list[3], 'archived, and on to the next')
    const got = (await stack.invoke('session::get', { session_id: list[2] })) as { meta: { metadata?: Record<string, unknown> } }
    expect(got.meta.metadata?.archived_at).toBeDefined()
    await picture(page, 'pinkeys-archived')
  })
})

test.describe('the archive key, before the engine answers', () => {
  test.skip(WHAT !== 'twice')
  /** Every `session::archive` waits here until it is let go; for these chats the engine is asked about one it doesn't have, and refuses. */
  const hold = async (page: Page, refuse: Set<string>) => {
    const held: (() => void)[] = []
    await page.routeWebSocket(/.*/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => {
        const frame = typeof message === 'string' && message.includes('session::archive') ? JSON.parse(message) : null
        if (frame?.type !== 'invokefunction' || frame.function_id !== 'session::archive') return server.send(message)
        const id = frame.data?.session_id
        console.log('TRY archive asked for', id, refuse.has(id) ? 'and refused' : '')
        const out = refuse.has(id) ? JSON.stringify({ ...frame, data: { ...frame.data, session_id: 'not-there' } }) : message
        held.push(() => server.send(out))
      })
      server.onMessage((message) => ws.send(message))
    })
    return { held, letGo: () => held.splice(0).forEach((send) => send()) }
  }
  const archived = async (stack: HarnessStack, id: string) => {
    const got = (await stack.invoke('session::get', { session_id: id })) as { meta: { metadata?: Record<string, unknown> } }
    return got.meta.metadata?.archived_at !== undefined
  }
  test('pressed twice at once: both are archived, the third is open', async ({ page, stack }) => {
    const engine = await hold(page, new Set())
    const list = await chats(page, stack)
    await row(page, list[0]).click()
    await at(page, list[0], 'the first')
    await page.getByLabel('message composer').click()
    await page.keyboard.press('Alt+Shift+S')
    await page.keyboard.press('Alt+Shift+S')
    await at(page, list[2], 'the third, with neither call answered')
    await expect.poll(() => engine.held.length).toBe(2)
    expect([await archived(stack, list[0]), await archived(stack, list[1])]).toEqual([false, false])
    await expect(page.getByText('2 chats archived', { exact: true })).toBeVisible()
    await picture(page, 'twice-archived')
    engine.letGo()
    await expect.poll(() => archived(stack, list[0])).toBe(true)
    await expect.poll(() => archived(stack, list[1])).toBe(true)
    await page.waitForTimeout(500)
    await at(page, list[2], 'it stays there')
  })
  test('refused, it opens again, unless the person has moved on', async ({ page, stack }) => {
    const refuse = new Set<string>()
    const engine = await hold(page, refuse)
    const list = await chats(page, stack)
    refuse.add(list[1])
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await page.getByLabel('message composer').click()
    await page.keyboard.press('Alt+Shift+S')
    await at(page, list[2], 'on to the next')
    await expect.poll(() => engine.held.length).toBe(1)
    engine.letGo()
    await expect(page.getByText(/^The chat was not archived/)).toBeVisible()
    await at(page, list[1], 'open again')
    await expect(row(page, list[1])).toBeVisible()
    await picture(page, 'twice-refused')
    await page.getByLabel('message composer').click()
    await page.keyboard.press('Alt+Shift+S')
    await at(page, list[2], 'on to the next again')
    await expect.poll(() => engine.held.length).toBe(1)
    await row(page, list[3]).click()
    await at(page, list[3], 'the person goes elsewhere')
    engine.letGo()
    await expect(row(page, list[1])).toBeVisible()
    await page.waitForTimeout(1_000)
    await at(page, list[3], 'and stays there')
  })
})
