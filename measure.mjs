// How many components each worker's page draws while calls come in, while somebody types, and while the pointer moves over it.
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-browser-sdk'
const [how, round, OUT, ...pages] = process.argv.slice(2)
mkdirSync(OUT, { recursive: true })
const sdk = registerWorker('ws://127.0.0.1:27630')
const call = (function_id, payload) => Promise.race([sdk.call({ function_id, payload }), new Promise((_, no) => setTimeout(() => no(new Error('no answer')), 8000))])
const quiet = (p) => p.catch((e) => { if (!quiet.said) { quiet.said = true; console.log('       a call failed:', String(e?.message ?? e).slice(0, 160)) } })
const STATUS = ['backlog', 'todo', 'in_progress', 'in_review']
if (how === 'plain' && round === '1') for (let i = 0; i < 200; i++) await quiet(call('kanban::ticket::create', { title: `Ticket ${i}, made up`, priority: ['low', 'medium', 'high'][i % 3], status: STATUS[i % 4] }))
const HOOK = () => {
  window.__drawn = 0
  const walk = (next, before) => {
    for (; next; next = next.sibling) {
      const old = next.alternate
      const isNew = !before
      if ([0, 1, 11, 14, 15].includes(next.tag) && (isNew || (next.flags & 1) === 1)) window.__drawn++
      // The same children as before: nothing under it was drawn.
      if (isNew || !old || next.child !== old.child) walk(next.child, before && old)
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {},
    onCommitFiberRoot(_, root) { try { walk(root.current, root.current.alternate) } catch { window.__drawn = Number.NaN } } }
}
const browser = await chromium.launch()
for (const pair of pages) {
  const scope = pair.split(':')[1]
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); await context.addInitScript(HOOK)
  const page = await context.newPage(); page.setDefaultTimeout(15000); const errors = []
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)))
  try {
    await page.goto(`http://127.0.0.1:27633/#/worker/${scope}`, { timeout: 120000, waitUntil: 'domcontentloaded' })
    await page.locator(`[data-iii-ui="${scope}"]`).first().waitFor({ state: 'attached', timeout: 60000 }); await page.waitForTimeout(4000)
    const cdp = await context.newCDPSession(page); await cdp.send('Performance.enable')
    const now = async () => ({ drawn: await page.evaluate(() => window.__drawn), script: (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'ScriptDuration').value * 1000 })
    const during = async (what, act) => { const a = await now(); await act(); await page.waitForTimeout(600); const b = await now(); console.log(`ROW ${scope} | ${what} | ${how} | ${round} | ${b.drawn - a.drawn} | ${(b.script - a.script).toFixed(0)}`) }
    if (round === '1') await page.screenshot({ path: `${OUT}/${scope}-${how}.png` })
    console.log('       cards in the page:', await page.getByText(/^KAN-\d+$/).count())
    await during('calls', async () => { for (let i = 0; i < 20; i++) { void quiet(call('kanban::ticket::update', { id: `KAN-${1 + i}`, title: `Ticket ${i}, ${how} ${round} ${Date.now() % 10000}` })); await page.waitForTimeout(400) } })
    await during('moves', async () => { for (let i = 0; i < 12; i++) { void quiet(call('kanban::ticket::update', { id: `KAN-${41 + i}`, status: STATUS[(i + Number(round) + (how === 'plain' ? 0 : 2)) % 4] })); await page.waitForTimeout(400) } })
    const field = page.locator(`[data-iii-ui="${scope}"] :is(input:not([type=checkbox],[type=radio],[type=range]), textarea):visible`).first()
    if (await field.count()) await during('typing', async () => { await field.click(); await page.keyboard.type('abcdefghij', { delay: 80 }); for (let i = 0; i < 10; i++) { await page.keyboard.press('Backspace'); await page.waitForTimeout(80) } })
    else console.log(`ROW ${scope} | typing | ${how} | ${round} | no field | -`)
    await during('opening', async () => { await page.getByText(/^Ticket 8\d, made up$/).first().click(); await page.waitForTimeout(1500); await page.keyboard.press('Escape'); await page.waitForTimeout(500) })
    await during('pointer', async () => { for (let i = 0; i < 60; i++) { await page.mouse.move(60 + (i % 12) * 95, 90 + Math.floor(i / 12) * 140); await page.waitForTimeout(40) } })
  } catch (e) { console.log(`ROW ${scope} | FAILED | ${how} | ${round} | ${String(e.message).split('\n')[0].slice(0, 200)}`); await page.screenshot({ path: `${OUT}/${scope}-${how}-failed.png` }).catch(() => {}) }
  if (errors.length) console.log(`       ${scope} ${how}: page errors`, errors.length, errors[0])
  await context.close()
}
await browser.close(); process.exit(0)
