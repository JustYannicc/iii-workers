import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const TITLES = ['Prune the old pear trees', 'Translate the picking guide', 'Compare two weather services', 'Check the harbor lights', 'Fix the mooring calculator']
const VIEW = { viewport: { width: 1280, height: 800 }, colorScheme: 'dark' as const }
test.use({ scenario: 'streamed-text', actionTimeout: 10_000, ...VIEW })

const row = (page: Page, id: string) => page.locator(`[data-conversation-id="${id}"]`).first()
const picture = (page: Page, name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
const shown = (page: Page) => page.locator('[data-pinned]').evaluateAll((l) => l.map((r) => (r as HTMLElement).dataset.conversationId))
const both = async (pages: Page[], ids: string[], why: string) => {
  for (const page of pages) await expect.poll(() => shown(page), { message: why, timeout: 10_000 }).toEqual(ids)
}
/** As the engine keeps them, by their position. */
const kept = async (stack: HarnessStack) =>
  ((await stack.invoke('session::list', { pinned: true })) as { sessions: { session_id: string; metadata: { pinned: { position: number } } }[] }).sessions
    .sort((a, b) => a.metadata.pinned.position - b.metadata.pinned.position)
    .map((s) => s.session_id)
const local = (page: Page) => page.evaluate(() => localStorage.getItem('iii-chat-pinned'))
const menu = async (page: Page, id: string, name: RegExp) => {
  await row(page, id).click({ button: 'right' })
  await page.getByRole('menuitem', { name }).click()
}

test('pinned on one device, pinned on the other, in the same order', async ({ page, stack, browser }) => {
  mkdirSync(PICS, { recursive: true })
  for (const [i, title] of TITLES.entries()) {
    await stack.invoke('session::ensure', { session_id: `t-${i}`, title, metadata: { surface: 'console', title_manual: true } })
    await stack.invoke('session::append', { session_id: `t-${i}`, message: { role: 'user', content: [{ type: 'text', text: title }], timestamp: Date.now() } })
  }
  // One is pinned already; this browser kept two by itself before.
  await stack.invoke('session::pin', { session_id: 't-3' })
  await openSession(page, stack)
  await page.evaluate(() => localStorage.setItem('iii-chat-pinned', JSON.stringify(['t-1', 't-2'])))
  await page.reload()
  await both([page], ['t-3', 't-1', 't-2'], 'its own go below the one that was there')
  await expect.poll(() => kept(stack)).toEqual(['t-3', 't-1', 't-2'])
  await expect.poll(() => local(page)).toBeNull()

  const other = await (await browser.newContext(VIEW)).newPage()
  await openSession(other, stack)
  const pages = [page, other]
  await both(pages, ['t-3', 't-1', 't-2'], 'the other device has them')

  await menu(other, 't-0', /^Pin/)
  await both(pages, ['t-0', 't-3', 't-1', 't-2'], 'pinned over there, on top here')
  await picture(page, 'pins-1-here')
  await picture(other, 'pins-2-there')

  await stack.invoke('session::pin', { session_id: 't-0', below: 't-1' })
  await both(pages, ['t-3', 't-1', 't-0', 't-2'], 'moved')

  await menu(page, 't-3', /^Unpin/)
  await both(pages, ['t-1', 't-0', 't-2'], 'taken off here, gone there')
  await page.getByRole('button', { name: 'Undo' }).click()
  await both(pages, ['t-3', 't-1', 't-0', 't-2'], 'and back in its place')

  await menu(page, 't-1', /^Archive/)
  await both(pages, ['t-3', 't-0', 't-2'], 'archived')
  await stack.invoke('session::unarchive', { session_id: 't-1' })
  await both(pages, ['t-3', 't-1', 't-0', 't-2'], 'unarchived it is back in its place')

  await page.reload()
  await both([page], ['t-3', 't-1', 't-0', 't-2'], 'after a reload')
  expect(await kept(stack)).toEqual(['t-3', 't-1', 't-0', 't-2'])
})
