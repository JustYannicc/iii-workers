// The three styles in a running console: chosen in Settings, on every page, after a reload without a flicker, with the key back.
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const U = 'http://127.0.0.1:27633/', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const failed = [], noise = new Set()
const is = (what, yes, seen) => { if (yes) console.log('ok    ', what); else { failed.push(what); console.log('FAILED', what, JSON.stringify(seen)) } }
const browser = await chromium.launch()
// What the page says about itself: tokens as the parts read them.
const token = (page, name) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
const card = (page, name) => page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name })
const settings = async (page) => { await page.goto(`${U}#/configuration`, { waitUntil: 'domcontentloaded' }); await page.reload(); await card(page, 'iii').waitFor({ timeout: 180000 }) }
const pages = [['chat', ''], ['workers', '#/workers'], ['cron', '#/worker/cron'], ['settings', '#/configuration']]
async function round(colorScheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme })
  // The row height in every frame since the page began to load.
  await context.addInitScript(() => {
    window.seen = []
    const frame = () => { if (document.getElementById('root')?.childElementCount) { const now = getComputedStyle(document.documentElement).getPropertyValue('--spacing-row-lg').trim(); if (window.seen.at(-1) !== now) window.seen.push(now) } requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
  page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 160)))
  await settings(page)
  for (const [name, file, row] of [['iii', 'iii', '2.25rem'], ['Calm', 'calm', '2rem'], ['T3 Code', 't3', '1.75rem']]) {
    await settings(page)
    await card(page, name).click(); await page.mouse.move(5, 895); await page.waitForTimeout(400)
    is(`${colorScheme}, ${name}: its card is the chosen one`, (await card(page, name).getAttribute('aria-checked')) === 'true')
    is(`${colorScheme}, ${name}: rows are ${row}`, (await token(page, '--spacing-row-lg')) === row, await token(page, '--spacing-row-lg'))
    for (const [where, hash] of pages) {
      await page.goto(U + hash); await page.reload(); await page.waitForTimeout(3500)
      const seen = await page.evaluate(() => window.seen)
      is(`${colorScheme}, ${name}, ${where}: nothing else from the first frame on`, seen.length === 1 && seen[0] === row, seen)
      await page.screenshot({ path: `${OUT}/${colorScheme}-${where}-${file}.png` })
    }
  }
  // The model picker comes with the style, where this commit has its looks.
  if (process.env.PICKER) for (const [name, file, look] of [['iii', 'iii', 'classic'], ['Calm', 'calm', 'iii'], ['T3 Code', 't3', 't3']]) {
    await settings(page); await card(page, name).click()
    await page.goto(U); await page.reload()
    await page.locator('[data-model-picker-trigger]:visible').first().click({ timeout: 40000 })
    const drawn = await page.locator('[data-model-picker-docked]').first().getAttribute('data-picker-look', { timeout: 15000 }).catch((e) => String(e).slice(0, 120))
    is(`${colorScheme}, ${name}: its own look of the picker`, drawn === look, drawn)
    await page.screenshot({ path: `${OUT}/${colorScheme}-picker-${file}.png` })
  }
  // Calm, a menu, the key, and more contrast.
  await settings(page); await card(page, 'Calm').click()
  await page.getByRole('combobox', { name: 'Interface theme' }).click(); await page.waitForTimeout(400)
  await page.screenshot({ path: `${OUT}/${colorScheme}-select-calm.png` }); await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+Shift+S'); await page.waitForTimeout(300)
  is(`${colorScheme}: the key goes to iii's own`, (await token(page, '--spacing-row-lg')) === '2.25rem')
  await page.keyboard.press('Alt+Shift+S'); await page.waitForTimeout(300)
  is(`${colorScheme}: and back`, (await token(page, '--spacing-row-lg')) === '2rem')
  is(`${colorScheme}: Calm has no frames`, /transparent|rgba\(0, 0, 0, 0\)/.test(await token(page, '--color-card-edge')), await token(page, '--color-card-edge'))
  await page.emulateMedia({ contrast: 'more', colorScheme }); await page.waitForTimeout(400)
  is(`${colorScheme}: with more contrast they are back`, !/transparent$/.test(await token(page, '--color-card-edge')), await token(page, '--color-card-edge'))
  await page.screenshot({ path: `${OUT}/${colorScheme}-settings-calm-more-contrast.png` })
  await context.close()
  // The phone follows: the choice is on the engine, not in this browser.
  const phone = await (await browser.newContext({ viewport: { width: 412, height: 915 }, colorScheme, hasTouch: true, isMobile: true })).newPage()
  await settings(phone); await phone.waitForTimeout(2500)
  is(`${colorScheme}: another browser has the same style`, (await card(phone, 'Calm').getAttribute('aria-checked')) === 'true')
  await phone.screenshot({ path: `${OUT}/${colorScheme}-phone-settings-calm.png` })
}
await round(process.argv[3]).catch((e) => failed.push(String(e.message).slice(0, 400)))
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
