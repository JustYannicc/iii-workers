import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 800 } })
test.setTimeout(240_000)

test('a page an agent opens for its chat reaches both windows that show it', async ({ page, context, stack }) => {
  const pics = process.env.TRY_PICS as string
  mkdirSync(pics, { recursive: true })
  const other = await context.newPage()
  await openSession(page, stack)
  await openSession(other, stack)
  await other.bringToFront()
  await other.locator('body').click({ position: { x: 4, y: 4 } })
  await other.waitForTimeout(1_500)
  const column = (p: typeof page) => p.locator('[data-workspace-pane-id]')
  const before = [await column(page).count(), await column(other).count()]
  const opened = await stack.invoke('ade::workspace::open', {
    screen: 'ext:browser',
    conversation_id: stack.ready.session.id,
  })
  console.log('OPENED', JSON.stringify(opened), 'columns before', before)
  expect(opened).toMatchObject({ placement: 'chat_panel' })
  await expect(column(other)).toHaveCount(before[1] + 1)
  await other.screenshot({ path: `${pics}/used-last.png` })
  await page.bringToFront()
  await page.locator('body').click({ position: { x: 4, y: 4 } })
  await expect(column(page)).toHaveCount(before[0] + 1)
  await page.screenshot({ path: `${pics}/other-when-used.png` })
  await page.reload()
  await expect(column(page)).toHaveCount(before[0] + 1)
  await expect(column(other)).toHaveCount(before[1] + 1)
  // The agent closes it: gone at once in the one used last, in the other when it is used.
  await stack.invoke('ade::workspace::close', { screen: 'ext:browser', conversation_id: stack.ready.session.id })
  await expect(column(page)).toHaveCount(before[0])
  await other.bringToFront()
  await other.locator('body').click({ position: { x: 4, y: 4 } })
  await expect(column(other)).toHaveCount(before[1])
})
