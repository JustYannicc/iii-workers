import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
test.use({ scenario: 'streamed-text', actionTimeout: 10_000, viewport: { width: 1280, height: 800 } })

for (const scheme of ['light', 'dark'] as const) {
  test.describe(scheme, () => {
    test.use({ colorScheme: scheme })
    test('the device stands under the bubble and covers none of its words', async ({ page, stack }) => {
      mkdirSync(PICS, { recursive: true })
      const append = (text: string, from: unknown) =>
        stack.invoke('session::append', {
          session_id: stack.ready.session.id,
          message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() },
          from,
        })
      await append('I have something in the downloads folder here, can you sort it?', { device: { name: 'Studio Mac', form: 'computer' }, system: 'macOS', app: 'iii in Chrome' })
      await append('And here?', { device: { form: 'phone' }, system: 'Android', app: 'iii Mobile' })
      await openSession(page, stack)
      const rows = page.locator('[data-message-role="user"]')
      await expect(rows).toHaveCount(2)
      for (const [n, text] of [[0, 'Sent from Studio Mac · macOS · iii in Chrome'], [1, 'Sent from phone · Android · iii Mobile']] as const) {
        await rows.nth(n).hover()
        const mark = rows.nth(n).locator('[data-message-action="sent-from"]')
        await expect(rows.nth(n).locator('.chat-user-actions')).toHaveCSS('opacity', '1')
        await expect(mark).toHaveAccessibleName(text)
        const [bubble, at] = await Promise.all([rows.nth(n).locator('.chat-user-bubble').boundingBox(), mark.boundingBox()])
        expect(at!.y).toBeGreaterThanOrEqual(bubble!.y + bubble!.height - 1)
        await mark.hover()
        await expect(page.getByText(text).last()).toBeVisible()
        await page.waitForTimeout(600)
        await page.screenshot({ path: `${PICS}/row-${n}-${scheme}.png` })
        // Its hint closes once the pointer is gone; it lay over the next message.
        await page.mouse.move(5, 5)
        await expect(page.getByRole('tooltip').or(page.locator('[data-slot="tooltip-content"]'))).toHaveCount(0)
      }
      await page.mouse.move(5, 5)
      await rows.nth(0).locator('[data-message-action="sent-from"]').focus()
      await expect(rows.nth(0).locator('.chat-user-actions')).toHaveCSS('opacity', '1')
    })
  })
}
