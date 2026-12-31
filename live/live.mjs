// The Workflows page in iii's released console, with this commit's workflow worker and a made-up model. The page is opened once and never
// reloaded. Its fallback read comes after 60 s, so what shows sooner came by an event.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const MODEL = { model: 'gpt-6.3-astra', provider: 'openai' }
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const failed = [], began = Date.now(), at = () => `${((Date.now() - began) / 1000).toFixed(1)} s`
const check = async (what, wait) => { const t = Date.now(); try { await wait; console.log('ok    ', what, `after ${((Date.now() - t) / 1000).toFixed(1)} s`) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const browser = await chromium.launch()
const open = async (viewport, colorScheme) => {
  const page = await (await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 2 })).newPage()
  page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
  await page.goto('http://127.0.0.1:27631/#/worker/workflow', { waitUntil: 'domcontentloaded', timeout: 120000 })
  return page
}
const pages = [await open({ width: 1100, height: 760 }, 'light'), await open({ width: 412, height: 860 }, 'dark')], [page] = pages
const shot = async (name) => { for (const [i, p] of pages.entries()) await p.screenshot({ path: `${OUT}/${name}-${i ? 'phone-dark' : 'wide-light'}.png` }) }
const everywhere = (text, timeout) => Promise.all(pages.map((p) => p.getByText(text, { exact: true }).first().waitFor({ timeout })))
try {
  await check('the page opens without runs', Promise.all(pages.map((p) => p.getByText('No workflow runs yet').waitFor({ timeout: 90000 }))))
  await page.waitForTimeout(3000)
  const { run_id } = call('workflow::start', { title: 'Write and check the ferry note', nodes: { draft: { task: 'Write one sentence about the ferry.', ...MODEL }, check: { task: 'Mark the note as checked with touch.', reads: 'draft', ...MODEL } } })
  console.log('      started', run_id, at())
  await check('the new run shows by itself', everywhere('Write and check the ferry note', 20000))
  await check('it says Running', everywhere('Running', 10000)); await shot('1-running')
  for (const p of pages) await p.getByRole('button', { name: /Write and check/ }).first().click()
  await check('the first step is counted as done', Promise.all(pages.map((p) => p.getByText('1 of 2 steps done').waitFor({ timeout: 40000 }))))
  await check('it says Needs approval', everywhere('Needs approval', 40000)); await page.waitForTimeout(500); await shot('2-needs-approval')
  const { pending } = call('approval::list-pending', {}); console.log('      held:', pending.map((p) => `${p.function_id} of ${p.session_id}`).join(', '))
  const [held] = pending
  call('approval::resolve', { session_id: held.session_id, function_call_id: held.function_call_id, decision: 'allow' })
  await check('after the yes it says Completed', everywhere('Completed', 40000)); await page.waitForTimeout(500); await shot('3-completed')
  await check('both steps are counted', everywhere('2 of 2 steps done', 5000))
  const stored = call('workflow::status', { run_id }); console.log('      stored:', stored.status)
  if (stored.status !== 'completed') failed.push(`stored as ${stored.status}`)
  for (const p of pages) { const wider = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (wider > 0) failed.push(`${wider} px wider than the screen`) }
} catch (e) { failed.push(String(e.message).slice(0, 500)); await shot('stopped-here').catch(() => {}) }
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : `all as it should be, ${at()}`)
await browser.close(); process.exit(failed.length ? 1 : 0)
