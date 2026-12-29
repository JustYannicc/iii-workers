import { expect, type Page, test } from '@playwright/test'
const which = process.env.WHICH as string
const name = which === 'after' ? 'Scroll to end' : 'jump to latest message'
const box = (p: Page) => p.locator('[contenteditable=true]').first()
const open = async (p: Page, theme: string) => { await p.goto(`/zz-chat.html?turns=30&theme=${theme}`); await box(p).waitFor(); await p.waitForTimeout(1500) }
const up = async (p: Page) => { const l = p.locator('[data-message-list]'); await l.hover(); await p.mouse.wheel(0, -900); await p.waitForTimeout(500) }
const gap = (p: Page) => p.locator('[data-message-list]').evaluate((l) => l.scrollHeight - l.clientHeight - l.scrollTop)
for (const theme of ['light', 'dark']) test(`look ${theme}`, async ({ page }) => {
  await open(page, theme); await up(page); const pill = page.getByRole('button', { name }); const b = (await pill.boundingBox())!; const c = (await page.locator('[data-message-list]').boundingBox())!
  console.log(`LOOK ${which} ${theme} pill ${JSON.stringify(b)} list bottom ${c.y + c.height} centre off ${b.x + b.width / 2 - (c.x + c.width / 2)} style ${await pill.evaluate((e) => { const s = getComputedStyle(e); return [s.backgroundColor, s.backdropFilter, s.color, s.borderColor, s.fontSize].join(' | ') })}`)
  await page.screenshot({ path: `/tmp/pictures/${which}-${theme}.png` }); await pill.hover(); await page.waitForTimeout(300); await page.screenshot({ path: `/tmp/pictures/${which}-${theme}-close.png`, clip: { x: b.x - 220, y: b.y - 60, width: b.width + 440, height: 230 }, scale: 'device' })
})
test('writing goes on', async ({ page }) => {
  await open(page, 'light'); await box(page).click(); await page.keyboard.type('hello '); await up(page)
  await page.getByRole('button', { name }).click(); await page.waitForTimeout(600); await page.keyboard.type('again'); const text = await box(page).innerText()
  console.log(`CARET ${which}: "${text}", ${await gap(page)} px from the end`); if (which === 'after') { expect(text.trim()).toBe('hello again'); expect(await gap(page)).toBeLessThan(3) }
})
test('while an answer is written', async ({ page }) => {
  await open(page, 'light'); await page.evaluate(() => (window as any).__start()); await page.waitForTimeout(800); await up(page)
  const pill = page.getByRole('button', { name }); const l = page.locator('[data-message-list]'); const before = await l.evaluate((e) => e.scrollTop)
  const words = (n: number) => page.evaluate(async (k) => { for (let i = 0; i < k; i++) { (window as any).__word(i % 12 === 11 ? 'end.\n\n' : 'word '); await new Promise((r) => setTimeout(r, 25)) } }, n)
  await words(120); expect(Math.abs((await l.evaluate((e) => e.scrollTop)) - before)).toBeLessThan(2); await expect(pill).toBeVisible()
  await pill.click(); await words(120); await page.waitForTimeout(500); expect(await gap(page)).toBeLessThan(3); await expect(pill).toHaveCount(0)
})
test('by key', async ({ page }) => {
  await open(page, 'light'); await up(page); const pill = page.getByRole('button', { name }); await pill.focus(); if (which === 'after') await page.screenshot({ path: '/tmp/pictures/after-focus.png' })
  await page.keyboard.press('Enter'); await page.waitForTimeout(600); expect(await gap(page)).toBeLessThan(3); expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-message-list'))).toBe(true)
})
test('on a phone', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, baseURL: 'http://127.0.0.1:4190' }); const page = await context.newPage()
  await open(page, 'dark'); await box(page).tap(); await page.keyboard.type('hello '); await page.locator('[data-message-list]').evaluate((l) => { l.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true })); l.scrollTop -= 900 }); await page.waitForTimeout(500)
  await page.screenshot({ path: `/tmp/pictures/${which}-phone.png` }); await page.getByRole('button', { name }).tap(); await page.waitForTimeout(600)
  const stays = await page.evaluate(() => !!document.activeElement?.closest('[contenteditable=true]')); console.log(`PHONE ${which}: the message box keeps the focus: ${stays}; ${await gap(page)} px from the end`)
  if (which === 'after') { expect(stays).toBe(true); expect(await gap(page)).toBeLessThan(3) } await context.close()
})
test('one picture of all', async ({ browser }) => {
  if (which === 'after') return; const { readFileSync } = await import('node:fs'); const src = (n: string) => `data:image/png;base64,${readFileSync(`/tmp/pictures/${n}-close.png`).toString('base64')}`
  const page = await browser.newPage({ viewport: { width: 1200, height: 660 }, deviceScaleFactor: 2 })
  await page.setContent(`<body style="margin:16px;font:600 15px Inter,system-ui,sans-serif;color:#333;background:#f6f6f6"><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 16px">${['before', 'after'].map((w) => `<div style="grid-column:1/3">${w === 'before' ? 'Before' : 'After'}</div>${['light', 'dark'].map((t) => `<img style="width:100%;border-radius:8px" src="${src(`${w}-${t}`)}">`).join('')}`).join('')}</div>`)
  await page.locator('body').screenshot({ path: '/tmp/pictures/scroll-to-end.png' }); await page.close()
})
