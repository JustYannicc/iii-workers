import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const out = process.argv[2]
mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
let bad = 0
for (const [size, viewport] of [['wide', { width: 1100, height: 820 }], ['phone', { width: 412, height: 915 }]]) {
  for (const theme of ['light', 'dark']) {
    for (const show of ['runs', 'steps', 'unknown']) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 2 })
      const said = []
      page.on('pageerror', (e) => said.push(String(e)))
      page.on('console', (m) => m.type() === 'error' && said.push(m.text()))
      await page.goto(`http://127.0.0.1:5199/stand.html?theme=${theme}&show=${show}`)
      await page.getByText({ empty: 'No workflow runs yet', error: 'Could not load workflows', loading: 'Loading workflows' }[show] ?? 'Release notes for version 2.4').first().waitFor({ timeout: 20000 }).catch(async (e) => { console.log('NOT THERE', show, JSON.stringify(said), (await page.evaluate(() => document.body.innerText)).slice(0, 600)); await page.screenshot({ path: `${out}/not-there.png` }); throw e })
      if (show === 'steps') {
        await page.getByRole('button', { name: /Release notes/ }).first().click()
        await page.getByText('Publish them').first().waitFor()
      }
      await page.waitForTimeout(400)
      const wider = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      const small = await page.evaluate(() => [...document.querySelectorAll('button,a')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 24).map((b) => `${b.textContent.slice(0, 30)} ${Math.round(b.getBoundingClientRect().height)}px`))
      console.log(size, theme, show, 'sideways', wider, 'low buttons', JSON.stringify(small), said.length ? JSON.stringify(said.slice(0, 3)) : 'no errors')
      if (wider > 0) bad++
      await page.screenshot({ path: `${out}/${size}-${theme}-${show}.png` })
      await page.close()
    }
  }
}
await browser.close()
process.exit(bad ? 1 : 0)
