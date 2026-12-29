import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const [url, dir] = process.argv.slice(2); const shots = `${dir}/shots3`; let bad = 0
const scene = JSON.parse(readFileSync(`${dir}/scene3.json`, 'utf8'))
const call = (fn, payload) => JSON.parse(execFileSync(`${dir}/scratch`, ['call', fn, JSON.stringify(payload)], { cwd: process.env.TREE, encoding: 'utf8' }) || 'null')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const alarm = (on) => (on ? writeFileSync(`${dir}/alarm`, '') : existsSync(`${dir}/alarm`) && rmSync(`${dir}/alarm`))
const step = async (name, run) => { try { const seen = await run(); console.log('ok    ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 900))) } catch (e) { bad += 1; console.log(`FAIL  ${name}: ${e.message.split('\n').slice(0, 5).join(' ')}`) } }
const runOnce = async (id) => {
  const rid = call('cron::schedules::run', { id }).run.id
  for (let i = 0; i < 60; i++) { await sleep(1000); const r = call('cron::runs::list', { id }).runs.find((x) => x.id === rid); if (r && r.status !== 'running') return r }
  throw new Error('never over')
}
const browser = await chromium.launch()
const open = async (scheme = 'dark') => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, timezoneId: 'Europe/Paris', locale: 'en-GB' })
  await context.addInitScript(() => localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user', 'automation'] }))); const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on('pageerror', (e) => console.log('PAGE ERROR', e.message.slice(0, 300)))
  await page.goto(url, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await page.getByLabel('message composer').first().waitFor({ timeout: 90_000 }); await page.waitForTimeout(4_000); return page
}
await open().then((p) => p.context().close(), (e) => console.log('warming up:', e.message.split('\n')[0]))
const page = await open()
const NAMES = ['Greenhouse alarm', 'Plan the garden', 'Order new seeds']
const order = async (p = page) => {
  const at = []
  for (const name of NAMES) { const box = await p.getByText(name).first().boundingBox(); at.push([name, Math.round(box?.y ?? -1)]) }
  return at.sort((a, b) => a[1] - b[1]).map(([n]) => n)
}
const mark = async (p = page) => p.getByText('Greenhouse alarm').first().evaluate((el) => (el.closest('[role="treeitem"],li,a,button')?.parentElement ?? el).innerHTML.match(/aria-label="[^"]*"|title="[^"]*"|sr-only[^>]*>[^<]*/g)?.join(' ') ?? '')
const list = (p, name) => p.screenshot({ path: `${shots}/${name}.png`, clip: { x: 0, y: 0, width: 420, height: 520 } })
let before
await step('the list before', async () => { await page.getByText('Order new seeds').first().click(); await page.waitForTimeout(1500); before = await order(); await list(page, 'q1-before'); return { before, mark: await mark() } })
await step('a quiet run leaves the row where it is', async () => {
  const r = await runOnce(scene.quiet); await page.waitForTimeout(3000); const after = await order(); const seen = { quiet: r.quiet, after, mark: await mark() }; await list(page, 'q2-after-quiet')
  if (!r.quiet || after.join() !== before.join() || /finished|done|unread/i.test(seen.mark)) throw new Error(JSON.stringify(seen)); return seen
})
await step('so does a second device', async () => { const p = await open('light'); const seen = { order: await order(p), mark: await mark(p) }; await list(p, 'q3-second-device-light'); await p.context().close(); if (seen.order.join() !== before.join()) throw new Error(JSON.stringify(seen)); return seen })
await step('a finding moves it up and marks it', async () => {
  alarm(true); const r = await runOnce(scene.quiet); await page.waitForTimeout(3000); alarm(false); const seen = { quiet: r.quiet, order: await order(), mark: await mark() }; await list(page, 'q4-finding')
  if (r.quiet || seen.order[0] !== 'Greenhouse alarm') throw new Error(JSON.stringify(seen)); return seen
})
await step('another quiet run takes nothing back', async () => { const m = await mark(); const r = await runOnce(scene.quiet); await page.waitForTimeout(3000); const seen = { quiet: r.quiet, order: await order(), before: m, mark: await mark() }; await list(page, 'q5-finding-stays'); if (!r.quiet || seen.order[0] !== 'Greenhouse alarm' || seen.mark !== m) throw new Error(JSON.stringify(seen)); return seen })
const toCron = async (p) => { for (let left = 4; ; left--) { try { await p.goto('about:blank'); await p.goto(`${url}#/worker/cron`, { timeout: 90_000, waitUntil: 'domcontentloaded' }); break } catch (e) { if (!left) throw e; await p.waitForTimeout(2000) } } await p.locator('.cron-saved-row').first().waitFor({ timeout: 90_000 }); await p.waitForTimeout(1500) }
const row = page.locator('.cron-saved-row', { hasText: 'Open reviews' })
await step('nothing to do, on the page', async () => { await toCron(page); await page.screenshot({ path: `${shots}/o1-page.png` }); const seen = await row.innerText(); if (!/Nothing to do/.test(seen) || /Open its chat/.test(seen)) throw new Error(seen); return seen })
await step('the field in the editor', async () => { await row.getByLabel(/^Actions for/).click(); await page.getByRole('menuitem', { name: 'Edit' }).click(); const d = page.getByRole('dialog'); await d.waitFor(); await page.waitForTimeout(1000); await d.getByText('Only if', { exact: true }).first().scrollIntoViewIfNeeded(); await page.screenshot({ path: `${shots}/o2-editor.png` }); await page.keyboard.press('Escape'); await page.waitForTimeout(500) })
await step('something to do: the agent starts, with the data', async () => {
  call('state::set', { scope: 'try', key: 'open-reviews', value: { run: true, context: 'Two reviews are open: #12 and #15.' } })
  for (let i = 0; i < 90; i++) { await sleep(1000); const r = call('cron::runs::list', { id: scene.check }).runs.find((x) => x.session_id && x.status !== 'running'); if (r) {
    const said = call('session::messages', { session_id: r.session_id }).messages.find((m) => m.message?.role === 'user').message.content
    const text = typeof said === 'string' ? said : said.map((c) => c.text ?? '').join(''); if (!text.includes('"Two reviews are open: #12 and #15."')) throw new Error(text); return { status: r.status, prompt: text } } }
  throw new Error('no run with a chat')
})
await step('Run now skips the check', async () => { call('state::set', { scope: 'try', key: 'open-reviews', value: false }); call('cron::schedules::pause', { id: scene.check }); await sleep(3000); const r = await runOnce(scene.check); if (r.nothing_to_do || !r.session_id) throw new Error(JSON.stringify(r)); return r })
console.log(`${bad} failed steps`); await browser.close(); process.exit(bad ? 1 : 0)
