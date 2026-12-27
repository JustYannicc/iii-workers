import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const TITLES = ['Prune the old pear trees', 'Translate the picking guide', 'Compare two weather services', 'Check the harbor lights']
const VIEW = { viewport: { width: 1280, height: 800 }, colorScheme: 'dark' as const }
test.use({ scenario: 'streamed-text', actionTimeout: 10_000, ...VIEW })

const row = (page: Page, id: string) => page.locator(`[data-conversation-id="${id}"]`).first()
const done = (page: Page, id: string) => row(page, id).getByText('Done', { exact: true })
const picture = (page: Page, name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
const readAt = async (stack: HarnessStack, id: string) => {
  const got = (await stack.invoke('session::get', { session_id: id })) as { meta: { status_since?: number; metadata?: Record<string, number> } }
  return { since: got.meta.status_since ?? 0, read: got.meta.metadata?.read_at }
}
/** A turn that begins and ends, as the harness writes it. */
async function turn(stack: HarnessStack, id: string) {
  await stack.invoke('session::set-status', { session_id: id, status: 'working' })
  await stack.invoke('session::set-status', { session_id: id, status: 'done' })
}

test('read on one device is read on the other, and marked unread on both', async ({ page, stack, browser }) => {
  mkdirSync(PICS, { recursive: true })
  for (const [i, title] of TITLES.entries()) {
    await stack.invoke('session::ensure', { session_id: `t-${i}`, title, metadata: { surface: 'console', title_manual: true } })
    await stack.invoke('session::append', { session_id: `t-${i}`, message: { role: 'user', content: [{ type: 'text', text: title }], timestamp: Date.now() } })
  }
  await openSession(page, stack)
  const other = await (await browser.newContext(VIEW)).newPage()
  await openSession(other, stack)
  await expect(row(other, 't-0')).toBeVisible()

  // The first result ever, heard live by both.
  await turn(stack, 't-0')
  await turn(stack, 't-1')
  await expect(done(page, 't-0')).toBeVisible()
  await expect(done(other, 't-0')).toBeVisible()
  await picture(other, 'read-1-both-unread')

  await row(page, 't-0').click()
  await expect(done(page, 't-0')).toHaveCount(0)
  await expect(done(other, 't-0')).toHaveCount(0)
  await expect(done(other, 't-1')).toBeVisible()
  const first = await readAt(stack, 't-0')
  expect(first.read).toBe(first.since)
  await picture(other, 'read-2-read-on-the-other')

  // It is open here, and stays unread.
  await row(page, 't-0').click({ button: 'right' })
  await picture(page, 'read-3-menu')
  await page.getByRole('menuitem', { name: 'Mark unread', exact: true }).click()
  await expect(done(page, 't-0')).toBeVisible()
  await expect(done(other, 't-0')).toBeVisible()
  await page.waitForTimeout(1_000)
  await expect(done(page, 't-0')).toBeVisible()

  // Opened over there it is read again; and a reload keeps what is unread.
  await row(other, 't-0').click()
  await expect(done(page, 't-0')).toHaveCount(0)
  await page.reload()
  await expect(done(page, 't-1')).toBeVisible()
  await expect(done(page, 't-0')).toHaveCount(0)

  // A second result while the chat is on screen over there.
  await turn(stack, 't-0')
  await expect.poll(async () => { const m = await readAt(stack, 't-0'); return m.read === m.since }).toBe(true)
  await expect(done(page, 't-0')).toHaveCount(0)

  // Several at once.
  await row(other, 't-0').click()
  await row(other, 't-1').click()
  await expect(done(page, 't-1')).toHaveCount(0)
  await row(page, 't-0').click()
  await row(page, 't-1').click({ modifiers: ['Control'] })
  await row(page, 't-1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Mark unread (2)' }).click()
  await expect(done(other, 't-0')).toBeVisible()
  await expect(done(other, 't-1')).toBeVisible()
  await picture(page, 'read-4-several')
})
