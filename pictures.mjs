// Both states of the chip, dark and light, wide and phone, with the words shown on hover.
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const out = process.argv[2]
mkdirSync(out, { recursive: true })
const index = await (await fetch('http://127.0.0.1:6047/index.json')).json()
const story = Object.values(index.entries).find((e) => e.name.startsWith('back in a long chat'))
if (!story) throw new Error('no such story')
const browser = await chromium.launch()
await Promise.all(
  ['dark', 'light'].flatMap((theme) => [['wide', 900], ['phone', 390]].map(async ([size, width]) => {
    const page = await browser.newPage({ viewport: { width, height: 340 }, deviceScaleFactor: 2, colorScheme: theme })
    await page.goto(`http://127.0.0.1:6047/iframe.html?id=${story.id}&viewMode=story&globals=theme:${theme}`)
    const chip = page.locator('[data-compact-before-send]:visible')
    await chip.waitFor({ timeout: 60_000 })
    await page.evaluate(() => document.fonts.ready)
    const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: `${out}/${name}-${size}-${theme}.png` }) }
    await shot('compact')
    await chip.hover(); await page.waitForTimeout(700); await shot('compact-words')
    await chip.click(); await page.mouse.move(1, 1); await shot('keep')
    console.log(size, theme, await chip.getAttribute('aria-pressed'), JSON.stringify(await chip.boundingBox()))
    if (await chip.getAttribute('aria-pressed') !== 'false') throw new Error('a click did not turn it to Keep')
  })),
)
await browser.close()
