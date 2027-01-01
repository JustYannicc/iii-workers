/// <reference lib="dom" />
import { expect, test } from '@playwright/test'
import { fixturePage } from './zz-fixture-page'
for (const theme of ['light', 'dark'] as const)
  test(theme, async ({ page }) => {
    await page.route('**/*', await fixturePage('zz-row.fixture.tsx', theme))
    await page.goto('http://ade.test/')
    await expect(page.locator('#both')).toBeVisible()
    for (const style of ['', ':root{--color-selected:transparent;--selected-weight:600}']) {
      if (style) await page.addStyleTag({ content: style })
      await page.waitForTimeout(400)
      console.log(theme, style ? 'CALM' : 'PLAIN', JSON.stringify(await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#root [id]')].map((e) => [e.id, getComputedStyle(e).backgroundColor])))))
      await page.screenshot({ path: `${process.env.GITHUB_WORKSPACE}/pictures-rows/row-${theme}-${style ? 'calm' : 'plain'}.png`, clip: { x: 0, y: 0, width: 340, height: 250 } })
    }
  })
