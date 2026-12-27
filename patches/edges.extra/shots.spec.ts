import { test } from '@playwright/test'
// Pictures of the call rows: settled, running, failed, waiting, opened; wide, narrow, dark.
for (const [name, width, scheme] of [['wide', 900, 'light'], ['dark', 900, 'dark'], ['narrow', 400, 'light']] as const)
  test(`shot ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 }); await page.emulateMedia({ colorScheme: scheme })
    await page.goto('/transcript-stress.html?turns=3'); await page.waitForTimeout(1200)
    const shot = (what: string) => page.screenshot({ path: `${process.env.SHOTS}/${name}-${what}.png` })
    await shot('settled')
    await page.evaluate(() => { const g = [...document.querySelectorAll<HTMLElement>('[data-can-collapse="true"] > .chat-tool-group__head')].at(-1); g?.click() }); await page.waitForTimeout(500)
    await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-message-action="toggle"]')].at(-2)?.click()); await page.waitForTimeout(500); await shot('opened')
    await page.evaluate(() => { window.__transcript?.startBatch('live', 14); window.__transcript?.holdCall('live-3') }); await page.waitForTimeout(900); await shot('live')
  })
