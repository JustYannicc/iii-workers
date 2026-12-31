// Export in a running console: iii's engine and released workers, a chat longer than what's loaded, and calls whose values the browser worker's page hides.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 26 }))
const TITLE = 'A long afternoon', TURNS = 400, from = Date.now() - TURNS * 60000
const { session_id } = call('session::create', { title: TITLE, kind: 'user' })
const say = (role, content, at, more = {}) => ({ role, timestamp: at, content, ...more })
const agent = { stop_reason: 'end', model: 'gpt-6.3-astra', provider: 'openai', error_message: null, usage: null }
const messages = []
for (let n = 0; n < TURNS; n++) {
  const at = from + n * 60000
  messages.push(say('user', [{ type: 'text', text: `Question number ${n}.` }], at))
  if (n % 100 === 1) {
    messages.push(say('assistant', [{ type: 'function_call', id: `c${n}`, function_id: 'browser::fetch', arguments: { url: `https://example.com/${n}`, proxy: 'http://me:MADEUPSECRET@proxy.example:8080' } }], at + 1000, { ...agent, stop_reason: 'function_call' }))
    messages.push({ role: 'function_result', function_call_id: `c${n}`, function_id: 'browser::fetch', content: [{ type: 'text', text: '{"status":200,"proxy":"http://me:MADEUPSECRET@proxy.example:8080"}' }], details: null, is_error: false, timestamp: at + 2000 })
  }
  messages.push(say('assistant', [{ type: 'text', text: `Answer number ${n}, with **bold** words.` }], at + 5000, agent))
}
for (let i = 0; i < messages.length; i += 100) call('session::append-many', { session_id, messages: messages.slice(i, i + 100) })
const failed = []
const check = (what, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', what, more); if (!ok) failed.push(what) }
const browser = await chromium.launch()
const open = async (prepare) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, acceptDownloads: true })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: U.slice(0, -1) })
  const page = await context.newPage(); page.setDefaultTimeout(60000)
  page.on('pageerror', (e) => check('no page error', false, e.message.slice(0, 200)))
  await prepare?.(page)
  await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
  const row = page.getByRole('button', { name: `open ${TITLE}`, exact: true }).first()
  await row.waitFor({ timeout: 180000 })
  return { page, row }
}
const menu = async (page, row, item) => {
  // It stays open after an export: the next one is a click away.
  const there = page.getByRole('menuitem', { name: item })
  if (await there.isVisible().catch(() => false)) return there
  await row.hover(); await page.getByRole('button', { name: `more actions for ${TITLE}` }).first().click()
  const sub = page.getByRole('menuitem', { name: 'Export' }); await sub.hover(); await sub.click().catch(() => {})
  const entry = page.getByRole('menuitem', { name: item }); await entry.waitFor()
  return entry
}
const there = (page) => page.getByRole('menuitem', { name: 'Copy as Markdown' })
const whole = (text) => Array.from({ length: TURNS }, (_, n) => n).filter((n) => !text.includes(`Question number ${n}.`) || !text.includes(`Answer number ${n}, `))
try {
  const { page, row } = await open()
  // The chat is open, so that only its end is loaded.
  await row.click(); await page.getByText(`Answer number ${TURNS - 1}, `).first().waitFor(); await page.waitForTimeout(1500)
  const loaded = await page.locator('[data-message-row]').count(); console.log('       rows in the page:', loaded)
  check('the first question is not in the page', await page.getByText('Question number 0.', { exact: true }).count() === 0)
  const entry = await menu(page, row, 'Download as Markdown'); await page.screenshot({ path: `${OUT}/menu.png` })
  const [download] = await Promise.all([page.waitForEvent('download'), entry.click()])
  const file = readFileSync(await download.path(), 'utf8')
  check('the file has every question and answer', whole(file).length === 0, `${file.length} characters, missing ${whole(file).slice(0, 5)}`)
  check('the file has the calls', (file.match(/browser::fetch/g) ?? []).length >= 4)
  check('what the worker hides is out of the file', !file.includes('MADEUPSECRET') && file.includes('[redacted]'))
  await page.getByText('Chat downloaded.', { exact: true }).waitFor(); check('the notice says so, with nothing held back to report', true); await page.screenshot({ path: `${OUT}/downloaded.png` })
  await (await menu(page, row, 'Copy as Markdown')).click(); await page.getByText('Chat copied.', { exact: true }).waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await there(page).waitFor({ state: 'hidden' }); check('Escape closes the menu', true)
  check('the copy has every question and answer', whole(copied).length === 0); check('what the worker hides is out of the copy', !copied.includes('MADEUPSECRET') && copied.includes('[redacted]'))
  await page.context().close()
} catch (e) { check('the export went through', false, String(e.message).slice(0, 500)) }
try {
  let stopped = 0
  const { page, row } = await open((p) => p.route(/browser\/page\.js/, (route) => { stopped++; return route.abort() }))
  await (await menu(page, row, 'Copy as Markdown')).click(); const notice = page.getByText(/^Chat copied\./); await notice.waitFor()
  console.log('       the notice:', await notice.innerText(), '| scripts stopped:', stopped)
  const copied = await page.evaluate(() => navigator.clipboard.readText()); await page.screenshot({ path: `${OUT}/page-missing.png` })
  check('without that page its values are left out, and the notice names it', stopped > 0 && !copied.includes('MADEUPSECRET') && copied.includes('left out') && /browser/.test(await notice.innerText()))
  check('the words are all there', whole(copied).length === 0)
} catch (e) { check('the export without that page went through', false, String(e.message).slice(0, 500)) }
await browser.close(); console.log(failed.length ? `FAILED: ${failed.join('; ')}` : 'all ok'); process.exit(failed.length ? 1 : 0)
