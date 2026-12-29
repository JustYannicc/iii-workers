// Settings > Chat > Auto-compact in a running console: the row for Claude Code chats, and what the harness stores.
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'
const shots = process.argv[3]; mkdirSync(shots, { recursive: true })
const iii = registerWorker('ws://127.0.0.1:49720', { workerName: 'try' })
const settings = () => iii.call({ function_id: 'harness::chat-settings::get', payload: {}, timeoutMs: 60_000 })
let bad = 0
const check = (what, ok, seen) => { if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${what}${ok ? '' : `: ${JSON.stringify(seen)}`}`) }
check('the default is there', (await settings()).claude_code?.auto_compact === 'default', await settings())
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' }); page.setDefaultTimeout(20_000)
const shot = (name) => page.screenshot({ path: `${shots}/${name}.png` })
try {
  await page.goto('http://127.0.0.1:49723/#/configuration', { timeout: 90_000 }); await page.waitForTimeout(4_000); await shot('1-settings')
  const open = page.locator('#settings-general-autocompact').getByRole('button', { name: 'Open' })
  await open.scrollIntoViewIfNeeded(); await open.click()
  const row = page.getByRole('region', { name: 'Claude Code chats' }); await row.waitFor(); await page.waitForTimeout(600); await shot('2-dialog')
  await row.screenshot({ path: `${shots}/3-row.png` })
  await row.getByRole('combobox').click(); await page.waitForTimeout(400); await shot('4-choices')
  await page.getByRole('option', { name: "Only at the model's limit" }).click(); await page.waitForTimeout(800); await shot('5-changed')
  check('the harness has the choice', (await settings()).claude_code?.auto_compact === 'model_limit', await settings())
  await page.getByRole('switch', { name: /compact/i }).first().click(); await page.waitForTimeout(800)
  check('a size for all chats takes the row away', (await row.count()) === 0); await shot('6-size-for-all')
} catch (e) { bad++; console.log(`FAIL ${e.message.slice(0, 400)}`); await shot('9-stopped') }
await browser.close(); console.log(bad ? `${bad} failed` : 'all ok'); process.exit(bad ? 1 : 0)
