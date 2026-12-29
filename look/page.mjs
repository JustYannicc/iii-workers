import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const [url, dir] = process.argv.slice(2); const shots = `${dir}/shots3`; let bad = 0
const scene = JSON.parse(readFileSync(`${dir}/scene.json`, 'utf8'))
const call = (fn, payload) => JSON.parse(execFileSync(`${dir}/scratch`, ['call', fn, JSON.stringify(payload)], { cwd: process.env.TREE, encoding: 'utf8' }) || 'null')
const step = async (name, run) => { try { const seen = await run(); console.log('ok    ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 900))) } catch (e) { bad += 1; console.log(`FAIL  ${name}: ${e.message.split('\n').slice(0, 5).join(' ')}`) } }
const browser = await chromium.launch()
const open = async (scheme = 'dark') => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, timezoneId: 'Europe/Paris', locale: 'en-GB' })
  const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on('pageerror', (e) => console.log('PAGE ERROR', e.message.slice(0, 300)))
  await page.goto(url, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await page.getByLabel('message composer').first().waitFor({ timeout: 90_000 }); await page.waitForTimeout(4_000); return page
}
await open().then((p) => p.context().close(), (e) => console.log('warming up:', e.message.split('\n')[0]))
const toCron = async (p) => { await p.goto('about:blank'); await p.goto(`${url}#/worker/cron`, { timeout: 90_000, waitUntil: 'domcontentloaded' }); await p.locator('.cron-saved-row').first().waitFor({ timeout: 90_000 }); await p.waitForTimeout(1500) }
const waits = 'Waits until the question in its chat is answered'
for (const scheme of ['dark', 'light']) {
  const page = await open(scheme)
  await step(`the chat with its question, ${scheme}`, async () => { await page.locator('[role="treeitem"],li,a,button').filter({ hasText: /ask me/i }).first().click(); await page.getByText('Which tree should go by the gate?').first().waitFor(); await page.waitForTimeout(2000); await page.screenshot({ path: `${shots}/w1-chat-${scheme}.png` }) })
  await step(`the page, ${scheme}`, async () => { await toCron(page); await page.screenshot({ path: `${shots}/w2-page-${scheme}.png` }); const row = await page.locator('.cron-saved-row', { hasText: 'Garden news' }).innerText(); if (!row.includes(waits)) throw new Error(row); return row })
  await page.context().close()
}
await step('after the answer it goes out', async () => {
  call('harness::ask::answer', { session_id: scene.chat, question_id: scene.question, by: { channel: 'chat' }, answers: [{ header: 'Tree', choice: 'Pear' }] })
  for (let i = 0; i < 90; i++) { await new Promise((r) => setTimeout(r, 1000)); const r = call('cron::runs::list', { id: scene.made }).runs.find((x) => x.id === scene.run); if (r.status !== 'running') { if (r.status !== 'ok') throw new Error(JSON.stringify(r)); const texts = JSON.stringify(call('session::messages', { session_id: scene.chat }).messages); if (texts.split('Tell me what is new in the garden.').length < 2) throw new Error('not in the chat'); return r } }
  throw new Error('never over')
})
console.log(`${bad} failed steps`); await browser.close(); process.exit(bad ? 1 : 0)
