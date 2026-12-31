import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(process.cwd() + '/')
const { chromium } = require('@playwright/test')
const out = process.argv[2]; mkdirSync(out, { recursive: true })
const browser = await chromium.launch(); let bad = 0
for (const theme of ['light', 'dark']) for (const width of [1100, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2 })
  await page.goto(`http://127.0.0.1:6106/iframe.html?id=settings-hooksline--all&viewMode=story&globals=theme:${theme}`)
  await page.locator('[data-harness-setting="acp-none"]').waitFor({ timeout: 60000 })
  await page.waitForTimeout(500)
  for (const words of ['can refuse its calls and hears when a call ends.', 'can refuse the calls it asks permission for', 'No hook can stop what it runs without asking.', 'but not refuse its calls.', 'Your iii hooks don’t reach it.'])
    if (!(await page.getByText(words).count())) { console.log(`MISSING at ${theme} ${width}: ${words}`); bad = 1 }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  if (wide > 0) { console.log(`${theme} ${width}: ${wide} px too wide`); bad = 1 }
  await page.screenshot({ path: `${out}/${theme}-${width}.png`, fullPage: true }); await page.close()
}
await browser.close(); console.log(bad ? 'NOT GOOD' : 'all lines there, nothing too wide'); process.exit(bad)
