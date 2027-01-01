import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const TITLES = ['Prune the old pear trees', 'Translate the picking guide', 'Compare two weather services', 'Check the harbor lights', 'Fix the mooring calculator']
test.use({ scenario: 'streamed-text', viewport: { width: 1280, height: 800 }, hasTouch: true, actionTimeout: 10_000, colorScheme: 'dark' })

const open = (page: Page) => page.locator('[data-chat-session-id]').first().getAttribute('data-chat-session-id')
const row = (page: Page, id: string) => page.locator(`[data-conversation-id="${id}"]`).first()
const picture = (page: Page, name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
const archived = async (stack: HarnessStack, id: string) => {
  const got = (await stack.invoke('session::get', { session_id: id })) as { meta: { metadata?: Record<string, unknown> } }
  return typeof got.meta.metadata?.archived_at === 'number'
}
/** A real finger: from 40 px beside the row's right end, clear of the handle for the list's width, to the left, `far` px; `hold` before it lets go. */
async function swipe(page: Page, id: string, far: number, hold?: () => Promise<unknown>) {
  const box = await row(page, id).boundingBox()
  if (!box) throw new Error(`no row ${id}`)
  const cdp = await page.context().newCDPSession(page)
  const y = box.y + box.height * 0.7
  const from = box.x + box.width - 40
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  await send('touchStart', from)
  for (let i = 1; i <= 14; i++) { await send('touchMove', from - (far * i) / 14); await page.waitForTimeout(16) }
  await page.waitForTimeout(250)
  await hold?.()
  console.log('TRY swipe', id, far, 'row', Math.round(box.width), 'before letting go', JSON.stringify(await row(page, id).evaluate((e) => { const r = e.closest<HTMLElement>('.row-swipe'); return r && [r.style.getPropertyValue('--row-swiped'), r.dataset.armed ?? ''] })))
  await send('touchEnd')
  await page.waitForTimeout(700)
  await cdp.detach()
}

test('a swipe does what the key and the menu do', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  for (const [i, title] of TITLES.entries()) {
    await stack.invoke('session::ensure', { session_id: `t-${i}`, title, metadata: { surface: 'console', title_manual: true } })
    await stack.invoke('session::append', { session_id: `t-${i}`, message: { role: 'user', content: [{ type: 'text', text: title }], timestamp: Date.now() } })
  }
  await openSession(page, stack)
  await expect(row(page, 't-0')).toBeVisible()
  const list = await page.locator('[data-conversation-id]').evaluateAll((l) => l.map((r) => (r as HTMLElement).dataset.conversationId as string))
  console.log('TRY the list', JSON.stringify(list))
  const [first, second, third, fourth] = list

  // Short: two buttons stay, nothing is done. Snooze asks how long.
  await swipe(page, third, 90)
  await expect(page.getByRole('button', { name: /^archive /i }).first()).toBeVisible()
  await picture(page, 'swipe-1-short')
  expect(await archived(stack, third)).toBe(false)
  await page.getByRole('button', { name: /^snooze /i }).last().tap()
  await expect(page.getByRole('menuitem').first()).toBeVisible()
  await picture(page, 'swipe-2-snooze')
  await page.keyboard.press('Escape')

  // Long: archived in the engine, and Undo brings it back.
  await swipe(page, second, 190, () => picture(page, 'swipe-3-long'))
  await expect.poll(() => archived(stack, second)).toBe(true)
  await picture(page, 'swipe-4-archived')
  await page.getByRole('button', { name: /^undo/i }).first().tap()
  await expect.poll(() => archived(stack, second)).toBe(false)

  // The open chat: on to the next one, as with the key.
  await row(page, first).tap({ position: { x: 24, y: 12 } })
  await expect.poll(() => open(page)).toBe(first)
  await swipe(page, first, 190)
  await expect.poll(() => archived(stack, first)).toBe(true)
  await expect.poll(() => open(page)).not.toBe(first)
  const next = await open(page)
  console.log('TRY after the open one was swiped away:', next, 'of', JSON.stringify(list))
  expect(list).toContain(next)
  await picture(page, 'swipe-5-next')
  expect(await archived(stack, fourth)).toBe(false)

  // The list as narrow as it gets: a long swipe is still one.
  const handle = await page.getByRole('separator', { name: 'resize Chats' }).boundingBox()
  if (!handle) throw new Error('no handle')
  await page.mouse.move(handle.x + 4, handle.y + 300)
  await page.mouse.down()
  await page.mouse.move(handle.x - 200, handle.y + 300, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await row(page, fourth).boundingBox())?.width ?? 999).toBeLessThan(150)
  await swipe(page, fourth, 135)
  await expect.poll(() => archived(stack, fourth)).toBe(true)
  await picture(page, 'swipe-6-narrow')
})
