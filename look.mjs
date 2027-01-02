// usage: look.mjs URL PICTURES
import { chromium } from '@playwright/test'
const [, , url, out] = process.argv, browser = await chromium.launch(); let bad = 0
const right = (what, ok, more = '') => { console.log(`${ok ? 'right' : 'WRONG'}: ${what} ${more}`); if (!ok) bad++ }
for (const [name, viewport, colorScheme, phone] of [['desktop-light', { width: 1280, height: 860 }, 'light', false], ['phone-dark', { width: 412, height: 915 }, 'dark', true]]) {
  const page = await (await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })).newPage(), errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => { try { localStorage.setItem('iii-send-key', 'mod-enter') } catch {} })
  try {
    await page.goto(`${url}#/worker/iii-directory`, { waitUntil: 'domcontentloaded' })
    await page.getByText('My setup').first().click({ timeout: 40000 }); await page.locator('.dir-mine h2').first().waitFor({ timeout: 15000 }); await page.waitForTimeout(800)
    const groups = await page.locator('.dir-mine h2').allInnerTexts(); right(`${name}: every group is there`, groups.length === 8, groups.join(' | '))
    const wide = await page.evaluate(() => { const s = document.querySelector('.dir-ui-kit-scroll'); return s.scrollWidth - s.clientWidth }); right(`${name}: nothing sticks out`, wide <= 0, `${wide} px`)
    right(`${name}: no contents`, !/zebra|Lisbon|Likes tables|plain words/.test(await page.locator('.dir-mine').innerText())); right(`${name}: no errors of the page`, errors.length === 0, errors.join(' | '))
  } catch (e) { right(name, false, e.message.split('\n')[0]) }
  await page.screenshot({ path: `${out}/${name}.png` })
}
await browser.close(); process.exit(bad ? 1 : 0)
