import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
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

const archived = async (stack: HarnessStack, id: string) => {
  const got = (await stack.invoke('session::get', { session_id: id })) as { meta: { metadata?: Record<string, unknown> } }
  return got.meta.metadata?.archived_at !== undefined
}

test.describe('sweep', () => {
  test.skip(WHAT !== 'sweep')
  const settled = async (stack: HarnessStack, id: string) => {
    const got = (await stack.invoke('session::get', { session_id: id })) as { meta: { metadata?: Record<string, unknown> } }
    return got.meta.metadata?.settled !== undefined
  }
  const button = (page: Page, id: string) => row(page, id).getByRole('button', { name: /^settle /i })
  const middle = async (page: Page, id: string) => {
    const box = await row(page, id).boundingBox()
    if (!box) throw new Error(`no row ${id}`)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  test('one drag down from a settle button takes the chats below along', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[0]).click()
    await at(page, list[0], 'the first')
    await row(page, list[1]).hover()
    const from = await button(page, list[1]).boundingBox()
    if (!from) throw new Error('no button')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    const to = await middle(page, list[3])
    await page.mouse.move(to.x, to.y, { steps: 12 })
    const taken = () => page.locator('[data-selected]').evaluateAll((l) => l.map((r) => (r as HTMLElement).dataset.conversationId))
    await expect.poll(taken).toEqual([list[1], list[2], list[3]])
    await picture(page, 'sweep-drag')
    // Outside the list nothing is taken.
    await page.mouse.move(900, to.y, { steps: 4 })
    await expect.poll(taken).toEqual([])
    await page.mouse.move(to.x, to.y, { steps: 4 })
    await expect.poll(taken).toEqual([list[1], list[2], list[3]])
    await page.mouse.up()
    await expect(page.getByText('3 chats settled', { exact: true })).toBeVisible()
    for (const id of list.slice(1, 4)) await expect.poll(() => settled(stack, id)).toBe(true)
    await at(page, list[0], 'the open one stays')
    await picture(page, 'sweep-settled')
    await page.getByRole('button', { name: 'Undo' }).click()
    for (const id of list.slice(1, 4)) await expect.poll(() => settled(stack, id)).toBe(false)
  })
  test('let go outside, or a plain press, is what it was', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[1]).hover()
    const from = await button(page, list[1]).boundingBox()
    if (!from) throw new Error('no button')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    const to = await middle(page, list[2])
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await page.mouse.move(900, to.y, { steps: 4 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    expect([await settled(stack, list[1]), await settled(stack, list[2])]).toEqual([false, false])
    await row(page, list[1]).hover()
    await button(page, list[1]).click()
    await expect.poll(() => settled(stack, list[1])).toBe(true)
    expect(await settled(stack, list[2])).toBe(false)
  })
  test('settling the open chat opens the next one', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await row(page, list[1]).hover()
    await button(page, list[1]).click()
    await at(page, list[2], 'the next one is open')
    await expect.poll(() => settled(stack, list[1])).toBe(true)
    await picture(page, 'settled-goes-on')
  })
  test('several are deleted after one question', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[0]).click()
    await at(page, list[0], 'the first')
    await row(page, list[2]).click({ modifiers: ['Shift'] })
    await row(page, list[2]).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete (3)' }).click()
    const question = page.getByRole('alertdialog')
    await expect(question).toContainText('Delete 3 chats?')
    await picture(page, 'delete-several')
    await question.getByRole('button', { name: 'Delete', exact: true }).click()
    for (const id of list.slice(0, 3)) await expect(row(page, id)).toHaveCount(0)
    await expect(row(page, list[3])).toBeVisible()
    await expect(question).toHaveCount(0)
  })
  test('archive and pin by key in a narrow pane, without the list', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await page.setViewportSize({ width: 520, height: 800 })
    await expect(row(page, list[1])).toHaveCount(0)
    await page.getByLabel('message composer').click()
    await page.keyboard.press('Alt+Shift+S')
    await expect.poll(() => archived(stack, list[1])).toBe(true)
    await expect.poll(() => open(page)).not.toBe(list[1])
    await expect(page.getByText('Chat archived', { exact: true })).toBeVisible()
    await picture(page, 'narrow-archived')
  })
})

test.describe('numbers', () => {
  test.skip(WHAT !== 'numbers')
  test('stand on the rows while the keys are held', async ({ page, stack }) => {
    const list = await chats(page, stack)
    await row(page, list[0]).click()
    await at(page, list[0], 'the first')
    await page.getByLabel('message composer').click()
    const numbers = page.locator('[data-chat-number]')
    await page.keyboard.down('Alt')
    await page.keyboard.down('Shift')
    await expect(numbers).toHaveText(list.map((_, i) => String(i + 1)))
    await picture(page, 'numbers')
    await page.keyboard.press('3')
    await at(page, list[2], 'chat 3')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
    await expect(numbers).toHaveCount(0)
  })
})

test.describe('link', () => {
  test.skip(WHAT !== 'link')
  test('of the open chat, by key', async ({ page, stack, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const list = await chats(page, stack)
    await row(page, list[1]).click()
    await at(page, list[1], 'the second')
    await page.getByLabel('message composer').click()
    await page.keyboard.press('Alt+Shift+K')
    await expect(page.getByText('Link copied', { exact: true })).toBeVisible()
    await picture(page, 'link-copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`#/chat/${list[1]}$`))
    await expect(page.getByText('Link copied', { exact: true })).toHaveCount(0)
    await page.keyboard.press('Control+K')
    await page.keyboard.type('copy link')
    await expect(page.getByText('Copy link to this chat')).toHaveCount(1)
    await picture(page, 'link-palette')
  })
})

test.describe('own', () => {
  test.skip(WHAT !== 'own')
  /** The ADE's entry in the engine's configuration folder, as a person would find it. */
  const file = (root: string): string => {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) continue
      const at = path.join(entry.parentPath, entry.name)
      if (/^\s*(value:)?\s*keybindings:/m.test(readFileSync(at, 'utf8'))) return at
    }
    throw new Error('the entry has no file')
  }
  const tabs = (page: Page) => page.getByRole('tab').count()
  test('recorded here, there on another device, and by hand', async ({ page, stack, browser }) => {
    mkdirSync(PICS, { recursive: true })
    await openSession(page, stack)
    const other = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' })).newPage()
    await openSession(other, stack)
    await page.keyboard.press('Control+/')
    const keys = (at: Page) => at.getByRole('button', { name: 'Change the keys: New workspace' })
    await keys(page).click()
    await page.keyboard.press('Alt+W')
    await expect(page.getByText('Not possible: the ADE uses it for "Close workspace".')).toBeVisible()
    await picture(page, 'own-taken')
    // The row keeps its name beside the message.
    const name = await page.getByText('New workspace', { exact: true }).evaluate((el) => el.scrollWidth <= el.clientWidth)
    expect(name).toBe(true)
    await page.keyboard.press('Alt+J')
    await expect(keys(page)).toContainText('J')
    await picture(page, 'own-recorded')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const before = await tabs(page)
    await page.locator('body').click({ position: { x: 640, y: 5 } })
    await page.keyboard.press('Alt+T')
    await page.waitForTimeout(500)
    expect(await tabs(page)).toBe(before)
    await page.keyboard.press('Alt+J')
    await expect.poll(() => tabs(page)).toBe(before + 1)
    // The other device has it without a reload.
    await other.keyboard.press('Control+/')
    await expect(keys(other)).toContainText('J')
    // And what is written by hand.
    const at = file(stack.ready.run_root)
    const text = readFileSync(at, 'utf8')
    console.log('TRY the file', at, '\n', text.slice(text.indexOf('keybindings:'), text.indexOf('keybindings:') + 200))
    writeFileSync(at, text.replace('Alt+J', 'Alt+K'))
    await expect(keys(other)).toContainText('K', { timeout: 10_000 })
    await other.getByRole('button', { name: 'Put the default keys back: New workspace' }).click()
    await expect(keys(other)).toContainText('T')
    await expect.poll(() => readFileSync(at, 'utf8')).not.toContain('keybindings')
  })
})
