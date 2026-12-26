import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

// Pictures and a phone, for one run only.
const PICS = process.env.TRY_PICS as string
test.use({ scenario: 'console-side-chat' })
test('a look at forking', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error.stack ?? error).slice(0, 600)))
  const session = stack.ready.session.id
  const chat = (id: string) => page.locator(`[data-chat-session-id="${id}"]`)
  const forks = async () => ((await stack.invoke('session::list', { limit: 50 })) as { sessions: { session_id: string; title: string; forked_from?: string; metadata?: unknown }[] }).sessions.filter((m) => m.forked_from === session)
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
  const completed = stack.waitForTurnCompleted()
  await stack.send()
  await completed
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSession(page, stack)
  await chat(session).locator('[data-message-role="assistant"]').last().hover()
  await picture('1-reply')
  await chat(session).locator('[data-message-action="fork"]').first().click()
  await expect.poll(async () => (await forks()).length).toBe(1)
  const [copy] = await forks()
  console.log('TRY copy', JSON.stringify(copy))
  await expect(chat(copy.session_id)).toBeVisible()
  await page.waitForTimeout(1000)
  await picture('2-copy')
  await chat(copy.session_id).locator(`[data-mention-id="${session}"]`).click()
  await expect(chat(session)).toBeVisible()
  await page.waitForTimeout(800)
  await picture('3-original')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(1200)
  await picture('4-phone')
  const more = chat(session).locator('[data-message-action="more"]').last()
  if (await more.isVisible()) {
    await more.click()
    await expect(page.locator('[data-message-action="fork-menu"]')).toBeVisible()
    const height = (await page.locator('[data-message-action="fork-menu"]').boundingBox())?.height
    console.log('TRY phone menu row height', height)
    await picture('5-phone-menu')
    await page.locator('[data-message-action="fork-menu"]').click()
    await expect.poll(async () => (await forks()).length).toBe(2)
    await page.waitForTimeout(1200)
    await picture('6-phone-copy')
  } else console.log('TRY no menu on the phone', page.url())
  console.log('TRY width', await page.evaluate(() => document.documentElement.scrollWidth))
  console.log('TRY page errors', JSON.stringify(errors))
  expect(errors).toEqual([])
})
