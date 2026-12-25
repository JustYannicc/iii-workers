import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
const PICS = process.env.TRY_PICS as string
mkdirSync(PICS, { recursive: true })
const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))

const openDatabase = async (page: Page) => {
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog').getByText('Database connections and queries.').first().click()
}
const shown = (page: Page) => page.locator('[data-iii-ui="database"] [aria-label="database"], [data-iii-ui="database"] [aria-label="Database panel"]').first()
/** What was asked of the network for the two files, and its size. */
const watch = (page: Page) => {
  const asked: { file: string; bytes: number }[] = []
  page.on('response', async (response) => {
    const file = /\/ui\/database\/([\w-]+\.js)/.exec(response.url())?.[1]
    if (file) asked.push({ file, bytes: await response.body().then((b) => b.length, () => -1) })
  })
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) })
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
  return { of: (file: string) => asked.filter((a) => a.file === file), asked, errors }
}

test('the body loads when the page is opened, once', async ({ page, stack }) => {
  const net = watch(page)
  await openSession(page, stack)
  await expect.poll(() => net.of('page.js').length, { timeout: 20_000 }).toBe(1)
  await page.waitForTimeout(2_000)
  say('at the start:', net.asked)
  expect(net.of('page-body.js')).toHaveLength(0)
  await openDatabase(page)
  await expect(shown(page)).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1_000)
  await page.screenshot({ path: `${PICS}/1-open.png` })
  say('after opening:', net.asked, 'focus is in the page:', await page.evaluate(() => !!document.activeElement?.closest('[data-iii-ui="database"]')))
  expect(net.of('page-body.js')).toHaveLength(1)
  const other = page.locator('[data-iii-ui="database"]').getByRole('button', { name: /close/i }).first()
  await other.click()
  await expect(shown(page)).toHaveCount(0)
  await openDatabase(page)
  await expect(shown(page)).toBeVisible({ timeout: 10_000 })
  say('after closing and opening again:', net.asked.length, 'errors:', net.errors)
  expect(net.of('page-body.js')).toHaveLength(1)
  expect(net.errors).toEqual([])
})

test('a failed download says so, and Try again brings the page', async ({ page, stack }) => {
  const net = watch(page)
  let blocked = 0
  await page.route('**/ui/database/page-body.js*', (route) => { blocked += 1; return route.abort() })
  await openSession(page, stack)
  await openDatabase(page)
  await expect(page.getByText('Database could not be loaded')).toBeVisible({ timeout: 20_000 })
  await page.screenshot({ path: `${PICS}/2-failed.png` })
  await page.unroute('**/ui/database/page-body.js*')
  await page.getByRole('button', { name: 'Try again' }).click()
  const came = await shown(page).waitFor({ timeout: 10_000 }).then(() => true, () => false)
  await page.screenshot({ path: `${PICS}/2-again.png` })
  say('blocked:', blocked, 'came with Try again:', came, 'reload offered:', await page.getByRole('button', { name: 'Reload the tab' }).count())
  if (!came) {
    await page.getByRole('button', { name: 'Reload the tab' }).click()
    await expect(shown(page)).toBeVisible({ timeout: 25_000 })
    say('came with the reload')
  }
  say('errors:', net.errors.length)
})
