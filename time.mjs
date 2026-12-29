// How long until the providers form has loaded, one window alone. node time.mjs LABEL URL
import { chromium } from '@playwright/test'
const [label, url] = process.argv.slice(2), browser = await chromium.launch(), page = await browser.newPage()
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 }); await page.waitForTimeout(8000) // the first load builds the page
for (let i = 1; i <= 3; i++) {
  await page.goto('about:blank'); const t = Date.now()
  await page.goto(`${url}#/configuration/workers/llm-router`, { waitUntil: 'domcontentloaded' })
  const form = await page.getByText('Default provider', { exact: true }).first().waitFor({ timeout: 60000 }).then(() => Date.now() - t, () => 'never')
  const card = await page.getByText(/keeps API/).first().waitFor({ timeout: 45000 }).then(() => Date.now() - t, () => 'not in 45 s')
  console.log(`TIME ${label} ${i}: form ${form} ms, key card ${card} ms`)
}
await browser.close()
