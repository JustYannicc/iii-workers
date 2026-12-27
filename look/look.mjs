import { chromium } from '@playwright/test'
import { readFileSync } from 'node:fs'
const [url, released, dir] = process.argv.slice(2)
const shots = `${dir}/shots`; JSON.parse(readFileSync(`${dir}/scene.json`, 'utf8'))
const browser = await chromium.launch(); let bad = 0
const step = async (name, run) => { try { const seen = await run(); console.log('ok    ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 700))) } catch (e) { bad += 1; console.log(`FAIL  ${name}: ${e.message.split('\n').slice(0, 3).join(' ')}`) } }
const open = async (address, { width = 1440, height = 900, scheme = 'dark', phone = false } = {}) => {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: 'Europe/Paris', locale: 'en-GB', hasTouch: phone, isMobile: phone })
  const page = await context.newPage(); page.setDefaultTimeout(15_000)
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message.slice(0, 300)))
  page.on('console', (m) => m.type() === 'error' && !/two children with the same key/.test(m.text()) && !m.location().url.includes(':4747') && console.log('console:', m.text().slice(0, 200)))
  await page.goto(address, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await page.getByLabel('message composer').first().waitFor({ timeout: 90_000 }); await page.waitForTimeout(4_000)
  const clear = page.getByText('Clear filters'); if (await clear.count()) await clear.first().click().catch(() => {})
  return page
}
const intoChat = async (page) => {
  const chat = page.getByText(/Keep the release moving/).first()
  if (!(await chat.isVisible())) { for (const name of [/^show chats$/i]) { const b = page.getByRole('button', { name }).first(); if (await b.count()) { await b.click().catch(() => {}); await page.waitForTimeout(1_200); if (await chat.isVisible()) break } } }
  if (!(await chat.isVisible())) console.log('buttons:', JSON.stringify(await page.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') || b.textContent).slice(0, 25))))
  await chat.click(); await page.waitForTimeout(2_500)
  const pane = page.locator('[data-context-pane-button]').first()
  if ((await pane.count()) && (await pane.getAttribute('aria-label')) !== 'Hide context pane') await pane.click()
  await page.waitForTimeout(3_000)
}
const lines = (page) => page.locator('section[aria-label="Schedules"] li').allInnerTexts()
// Vite compiles the page on its first load; the console's connection may give up meanwhile.
await open(url).then((p) => p.context().close(), (e) => console.log('warming up:', e.message.split('\n')[0]))
const page = await open(url)
await step('the chat and its panel open', () => intoChat(page))
await step('the agent sets its three reminders, once allowed', async () => {
  let pressed = 0
  for (const end = Date.now() + 5_000; Date.now() < end && pressed < 3; ) { const yes = page.getByRole('button', { name: /^approve$/i }).first(); if (await yes.isVisible()) { await yes.click(); pressed += 1 } await page.waitForTimeout(1_500) }
  await page.waitForTimeout(6_000); return pressed
})
await step('the block lists what writes into this chat', async () => { const got = await lines(page); if (got.length !== 6) throw new Error(`${got.length} rows: ${JSON.stringify(got)}`); if (got.join().includes('Water')) throw new Error('another chat’s'); return got })
await step('Observers keeps only the other one', async () => { const got = await page.locator('section[aria-label="Observers"]').innerText(); if (/build is green|release notes/.test(got)) throw new Error(got); return got })
await page.screenshot({ path: `${shots}/1-dark.png` })
const block = page.locator('section[aria-label="Schedules"]')
await step('picture of the block', () => block.screenshot({ path: `${shots}/1-block-dark.png` }).then(() => {}))
await step('pause and resume', async () => {
  const row = block.locator('li', { hasText: 'Keep going' }); const flip = row.getByLabel('Keep going until the list is done', { exact: true })
  await flip.click(); await row.getByText('paused').waitFor(); await page.screenshot({ path: `${shots}/2-paused.png` }); await flip.click(); await row.getByText(/next in/).waitFor()
})
await step('run now writes into the chat', async () => { await block.getByLabel('Run Keep going until the list is done now').click(); await page.getByText('Go on with the list').first().waitFor({ timeout: 30_000 }); await page.waitForTimeout(3_000); await page.screenshot({ path: `${shots}/3-ran.png` }); return lines(page) })
await step('a reminder opens in the console’s dialog', async () => { await block.getByLabel(/^Show Look whether the build/).click(); await page.getByRole('dialog').waitFor(); await page.screenshot({ path: `${shots}/4-reminder.png` }); await page.keyboard.press('Escape') })
await step('hidden, its reminders are back in Observers', async () => {
  await page.evaluate(() => localStorage.setItem('iii-context-hidden', JSON.stringify(['cron-schedules']))); await page.reload(); await page.waitForTimeout(8_000); await intoChat(page)
  const got = await page.locator('section[aria-label="Observers"]').innerText(); if (!/build is green/.test(got)) throw new Error(got); await page.screenshot({ path: `${shots}/5-hidden.png` })
  await page.evaluate(() => localStorage.removeItem('iii-context-hidden'))
})
for (const [name, address, options] of [['6-light', url, { scheme: 'light' }], ['7-narrow', url, { width: 1000 }], ['8-phone', url, { width: 390, height: 844, phone: true }], ['0-before', released, {}]])
  await step(name, async () => { const p = await open(address, options); try { await intoChat(p) } finally { await p.screenshot({ path: `${shots}/${name}.png` }); const b = p.locator('section[aria-label="Schedules"]'); if (await b.count()) await b.first().screenshot({ path: `${shots}/${name}-block.png` }).catch(() => {}); await p.context().close() } })
console.log(`${bad} failed steps`); await browser.close(); process.exit(bad ? 1 : 0)
