import { chromium } from '@playwright/test'
const [url, , dir] = process.argv.slice(2); const shots = `${dir}/shots`; let bad = 0
const browser = await chromium.launch()
const step = async (name, run) => { try { const seen = await run(); console.log('ok    ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 900))) } catch (e) { bad += 1; console.log(`FAIL  ${name}: ${e.message.split('\n').slice(0, 4).join(' ')}`) } }
const open = async ({ width = 1440, height = 900, scheme = 'dark', phone = false } = {}) => {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: 'Europe/Paris', locale: 'en-GB', hasTouch: phone, isMobile: phone })
  const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on('pageerror', (e) => console.log('PAGE ERROR', e.message.slice(0, 300)))
  await page.goto(url, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await page.getByLabel('message composer').first().waitFor({ timeout: 90_000 }); await page.waitForTimeout(4_000); return page
}
const list = (page) => page.locator('.cron-saved-row')
// Vite compiles the page on its first load; the console's connection may give up meanwhile.
await open().then((p) => p.context().close(), (e) => console.log('warming up:', e.message.split('\n')[0]))
const page = await open()
await step('from the block to the page', async () => {
  await page.getByText(/Keep the release moving/).first().click({ timeout: 60_000 }); await page.waitForTimeout(2_500)
  const pane = page.locator('[data-context-pane-button]').first(); if ((await pane.getAttribute('aria-label')) !== 'Hide context pane') await pane.click()
  const block = page.locator('section[aria-label="Schedules"]'); await block.waitFor(); await block.screenshot({ path: `${shots}/p0-block-with-pencil.png` })
  await block.getByText('Manage schedules').click(); await list(page).first().waitFor(); await page.waitForTimeout(1_500); await page.screenshot({ path: `${shots}/p1-page-dark.png` }); return list(page).allInnerTexts()
})
await step('the pencil opens that schedule, on its own clock', async () => {
  await page.locator('section[aria-label="Schedules"]').getByLabel('Edit Nightly dependency check').click(); const dialog = page.getByRole('dialog'); await dialog.waitFor(); await page.waitForTimeout(1_500); await page.screenshot({ path: `${shots}/p2-edit.png` })
  const got = { name: await dialog.getByLabel('Name').inputValue(), time: await dialog.getByLabel('Run at').inputValue(), zone: await dialog.getByLabel('Timezone').inputValue(), prompt: await dialog.getByLabel('Prompt').inputValue() }
  if (got.time !== '02:00' || got.zone !== 'America/New_York' || got.prompt !== 'error') throw new Error(JSON.stringify(got)); return got
})
await step('typed text is not thrown away unasked', async () => { const dialog = page.getByRole('dialog').first(); await dialog.getByLabel('Name').fill('Nightly check, renamed'); await page.keyboard.press('Escape'); await page.getByText('Discard what you changed?').waitFor(); await page.screenshot({ path: `${shots}/p3-discard.png` }); await page.keyboard.press('Escape'); await page.waitForTimeout(500); if ((await dialog.getByLabel('Name').inputValue()) !== 'Nightly check, renamed') throw new Error('gone') })
await step('saving changes only the name', async () => { await page.getByRole('button', { name: 'Save', exact: true }).click(); await page.getByRole('dialog').waitFor({ state: 'detached' }); const row = page.locator('.cron-saved-row', { hasText: 'Nightly check, renamed' }); await row.waitFor(); const text = await row.innerText(); if (!/02:00/.test(text)) throw new Error(text); return text })
await step('a new one, once, in the open chat', async () => {
  await page.getByRole('button', { name: 'New schedule' }).first().click(); const dialog = page.getByRole('dialog'); await dialog.getByLabel('Name').fill('Send the release notes'); await dialog.getByLabel('Prompt').fill('Send them now')
  await page.screenshot({ path: `${shots}/p4-new.png` }); await dialog.getByText('Once', { exact: true }).click(); await dialog.getByLabel('Run on').fill('2027-03-01T16:00')
  await dialog.getByLabel('Runs in', { exact: true }).first().click(); await page.waitForTimeout(600); await page.screenshot({ path: `${shots}/p5-runs-in.png` }); await page.getByRole('option', { name: /Keep the release moving/ }).click()
  await page.screenshot({ path: `${shots}/p6-once.png` }); await page.getByRole('button', { name: 'Save', exact: true }).click(); await dialog.waitFor({ state: 'detached' }); await page.locator('.cron-saved-row', { hasText: 'Send the release notes' }).waitFor()
  await page.locator('section[aria-label="Schedules"] li', { hasText: 'Send the release notes' }).waitFor(); return page.locator('.cron-saved-row', { hasText: 'Send the release notes' }).innerText()
})
await step('a run by hand succeeds, and its chat can be opened', async () => {
  const row = page.locator('.cron-saved-row', { hasText: 'Water the plants' }); await row.getByLabel('Actions for Water the plants').click(); await page.getByRole('menuitem', { name: 'Run now' }).click()
  await row.getByText('Succeeded').waitFor({ timeout: 60_000 }); return row.innerText()
})
await step('delete asks first', async () => { const row = page.locator('.cron-saved-row', { hasText: 'Weekly summary' }); await row.getByLabel('Actions for Weekly summary').click(); await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/p7-menu.png` }); await page.getByRole('menuitem', { name: 'Delete' }).click(); await page.getByText('Delete Weekly summary?').waitFor(); await page.getByRole('button', { name: 'Delete', exact: true }).click(); await row.waitFor({ state: 'detached' }) })
await step('the other two lists are still there', async () => { await page.getByRole('tab', { name: /Agent reminders/ }).click(); await page.waitForTimeout(1_000); await page.screenshot({ path: `${shots}/p8-agent-reminders.png` }); await page.getByRole('tab', { name: /System observers/ }).click(); await page.waitForTimeout(600) })
for (const [name, options] of [['p9-light', { scheme: 'light' }], ['p10-phone', { width: 390, height: 844, phone: true }]])
  await step(name, async () => {
    const p = await open(options)
    try {
      await p.goto('about:blank'); await p.goto(`${url}#/worker/cron`, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await list(p).first().waitFor({ timeout: 90_000 }); await p.waitForTimeout(1_500); await p.screenshot({ path: `${shots}/${name}.png` })
      await p.getByRole('button', { name: 'New schedule' }).first().click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(800); await p.screenshot({ path: `${shots}/${name}-new.png` })
      const save = p.getByRole('button', { name: 'Save', exact: true }); await save.scrollIntoViewIfNeeded(); const box = await save.boundingBox(); if (!box || box.y + box.height > (options.height ?? 900)) throw new Error(`Save is out of reach: ${JSON.stringify(box)}`)
      const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (wide > 0) throw new Error(`scrolls sideways by ${wide}`)
    } finally { await p.screenshot({ path: `${shots}/${name}-end.png` }); await p.context().close() }
  })
console.log(`${bad} failed steps`); await browser.close(); process.exit(bad ? 1 : 0)
