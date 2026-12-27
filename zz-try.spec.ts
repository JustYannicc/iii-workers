import { mkdirSync } from 'node:fs'
import { CHROME_ON_LINUX, expect, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
test.use({
  scenario: 'streamed-text',
  userAgent: CHROME_ON_LINUX,
  actionTimeout: 15_000,
  viewport: { width: 1280, height: 800 },
})

const TELL = 'Tell agents which device you write on'
const NAME = 'Name of this device'

for (const scheme of ['light', 'dark'] as const) {
  test.describe(scheme, () => {
    test.use({ colorScheme: scheme })

    test('the setting names this device and turns it off', async ({
      page,
      stack,
    }) => {
      mkdirSync(PICS, { recursive: true })
      await openSession(page, stack)
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
      const toggle = page.getByRole('switch', { name: TELL })
      await toggle.scrollIntoViewIfNeeded()
      await expect(toggle).toBeChecked()
      const field = page.getByRole('textbox', { name: NAME })
      await field.fill('Studio Mac')
      await field.press('Enter')
      await expect(page.getByText('Agents read: Studio Mac · Linux · iii in Chrome')).toBeVisible()
      await page.screenshot({ path: `${PICS}/settings-${scheme}.png` })
      await page.setViewportSize({ width: 390, height: 844 })
      await toggle.scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${PICS}/settings-phone-${scheme}.png` })
      await toggle.click()
      await expect(field).toHaveCount(0)
      const settings = await stack.invoke('harness::chat-settings::get', {})
      expect(settings).toMatchObject({ tell_device: false })
    })

    test('a message shows where it was written when it is pointed at', async ({
      page,
      stack,
    }) => {
      mkdirSync(PICS, { recursive: true })
      const session_id = stack.ready.session.id
      const append = (text: string, from?: unknown) =>
        stack.invoke('session::append', {
          session_id,
          message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() },
          ...(from ? { from } : {}),
        })
      await append('Written before anybody said a device.')
      await append('I have something in the downloads folder here, can you sort it?', {
        device: { name: 'Studio Mac', form: 'computer' }, system: 'macOS', app: 'iii in Chrome',
      })
      await append('And what about here?', {
        device: { form: 'phone' }, system: 'Android', app: 'iii Mobile',
      })
      await openSession(page, stack)
      const rows = page.locator('[data-message-role="user"]')
      await expect(rows).toHaveCount(3)
      await expect(rows.nth(0).locator('.chat-user-from')).toHaveCount(0)
      await page.screenshot({ path: `${PICS}/chat-${scheme}.png` })
      for (const [n, text] of [
        [1, 'Sent from Studio Mac · macOS · iii in Chrome'],
        [2, 'Sent from phone · Android · iii Mobile'],
      ] as const) {
        await rows.nth(n).hover()
        const mark = rows.nth(n).getByRole('button', { name: text })
        await expect(mark).toHaveCSS('opacity', '1')
        await mark.hover()
        await page.waitForTimeout(900)
        await page.screenshot({ path: `${PICS}/mark-${n}-${scheme}.png` })
      }
    })
  })
}
