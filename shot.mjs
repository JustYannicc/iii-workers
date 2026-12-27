import { chromium } from '@playwright/test'
const [base, dir] = process.argv.slice(2); const browser = await chromium.launch(); let bad = 0
for (const [name, theme, width] of [['dark', 'dark', 760], ['light', 'light', 760], ['narrow', 'dark', 390]]) {
  const page = await browser.newPage({ viewport: { width, height: 480 }, colorScheme: theme }); page.on('pageerror', (e) => { bad += 1; console.log('PAGE ERROR', e.message.slice(0, 300)) })
  await page.goto(`${base}/iframe.html?id=chat-messages-no-person-sent--each-kind&viewMode=story&globals=theme:${theme}`, { timeout: 90000 })
  await page.locator('[data-message-role="sent-by-worker"]').first().waitFor({ timeout: 60000 }); await page.waitForTimeout(1500)
  console.log(name, JSON.stringify(await page.locator('[data-message-role^="sent-by"]').allInnerTexts())); await page.screenshot({ path: `${dir}/${name}.png` }); await page.close()
}
await browser.close(); process.exit(bad ? 1 : 0)
