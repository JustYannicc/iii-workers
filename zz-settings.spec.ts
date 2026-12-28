import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { CHROME_ON_LINUX, expect, type HarnessStack, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const TELL = 'Tell agents which device you write on'
const NAME = 'Name of this device'

test.use({ scenario: 'streamed-text', userAgent: CHROME_ON_LINUX, actionTimeout: 10_000 })

async function openRow(page: Page) {
  const toggle = page.getByRole('switch', { name: TELL })
  // On a phone the gear sits in the menu: the address opens General on both.
  await page.evaluate(() => {
    window.location.hash = '#/configuration'
  })
  await page.waitForTimeout(1_500)
  if ((await toggle.count()) === 0) {
    const general = page.getByRole('button', { name: /^General/ }).or(page.getByRole('link', { name: /^General/ }))
    await general.first().click()
  }
  await expect(toggle).toBeVisible()
  await toggle.scrollIntoViewIfNeeded()
  return toggle
}

for (const [name, width, height] of [['phone', 390, 844]] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test.describe(`${name} ${scheme}`, () => {
      test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } })
      test('names this device and turns it off', async ({ page, stack }: { page: Page; stack: HarnessStack }) => {
        mkdirSync(PICS, { recursive: true })
        await openSession(page, stack)
        await page.setViewportSize({ width, height })
        await page.waitForTimeout(500)
        const shot = (what: string) => page.screenshot({ path: `${PICS}/${what}-${name}-${scheme}.png` })
        await shot('before')
        const toggle = await openRow(page)
        await expect(toggle).toBeChecked()
        await expect(page.getByText('Give it a name')).toBeVisible()
        await shot('no-name')
        const field = page.getByRole('textbox', { name: NAME })
        await field.fill('Studio Mac')
        await field.press('Enter')
        await expect(page.getByText('Agents read: Studio Mac · Linux · iii in Chrome')).toBeVisible()
        await shot('named')
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        expect(wide, 'nothing sticks out to the side').toBeLessThanOrEqual(0)
        await toggle.click()
        await expect(field).toHaveCount(0)
        await expect.poll(() => stack.invoke('harness::chat-settings::get', {})).toMatchObject({ tell_device: false })
        await shot('off')
      })
    })
  }
}
