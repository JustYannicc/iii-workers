import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const [url, dir] = process.argv.slice(2); const shots = `${dir}/shots3`; let bad = 0
const { chat } = JSON.parse(readFileSync(`${dir}/scene.json`, 'utf8'))
const step = async (name, run) => { try { const seen = await run(); console.log('ok    ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 900))) } catch (e) { bad += 1; console.log(`FAIL  ${name}: ${e.message.split('\n').slice(0, 5).join(' ')}`) } }
const browser = await chromium.launch()
const open = async (scheme = 'dark') => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, timezoneId: 'Europe/Paris', locale: 'en-GB' })
  await context.addInitScript(() => localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user', 'automation'] }))); const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on('pageerror', (e) => console.log('PAGE ERROR', e.message.slice(0, 300)))
  await page.goto(url, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await page.getByLabel('message composer').first().waitFor({ timeout: 90_000 }); await page.waitForTimeout(4_000); return page
}
await open().then((p) => p.context().close(), (e) => console.log('warming up:', e.message.split('\n')[0]))
const toCron = async (p) => { await p.goto('about:blank'); await p.goto(`${url}#/worker/cron`, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await p.locator('.cron-saved-row').first().waitFor({ timeout: 90_000 }); await p.waitForTimeout(1500) }
for (const scheme of ['dark', 'light']) {
  const page = await open(scheme)
  await step(`both runs in one chat, ${scheme}`, async () => { await page.getByText('Morning round').first().click(); await page.getByText('Which rounds do you remember?').first().waitFor(); await page.waitForTimeout(1500); await page.screenshot({ path: `${shots}/f1-chat-${scheme}.png` }); const text = await page.locator('body').innerText(); const n = text.split('the first round I see').length - 1; if (n < 2) throw new Error(`${n} first rounds`); return { firstRounds: n } })
  await step(`the page, ${scheme}`, async () => { await toCron(page); await page.screenshot({ path: `${shots}/f2-page-${scheme}.png` }); const row = await page.locator('.cron-saved-row', { hasText: 'Morning round' }).innerText(); if (!row.includes('Each run starts fresh in its chat')) throw new Error(row); return row })
  await step(`the third choice, ${scheme}`, async () => {
    await page.locator('.cron-saved-row', { hasText: 'Morning round' }).getByLabel(/^Actions for/).click(); await page.getByRole('menuitem', { name: 'Edit' }).click()
    const d = page.getByRole('dialog'); await d.waitFor(); await page.waitForTimeout(800); await page.screenshot({ path: `${shots}/f3-editor-${scheme}.png` })
    await d.getByLabel('Runs in').first().click(); await page.waitForTimeout(800); await page.screenshot({ path: `${shots}/f4-choices-${scheme}.png` })
    if (!(await page.getByText('Same chat, fresh session').count())) throw new Error('no third choice')
  })
  await page.context().close()
}
console.log(`${bad} failed steps`); await browser.close(); process.exit(bad ? 1 : 0)
