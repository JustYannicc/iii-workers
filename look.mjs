import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(process.cwd() + '/')('@playwright/test')
const OUT = process.argv[2]; mkdirSync(OUT, { recursive: true })
const call = (f, d) => execFileSync(process.env.III, ['--no-update-check', 'call', '--engine', process.env.ENGINE, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000, env: JSON.parse(process.env.CALLENV) })
let bad = 0
const errors = []
const check = async (what, wait) => { try { await wait(); console.log('ok   ', what) } catch (e) { bad++; console.log('RED  ', what, String(e.message).split('\n')[0].slice(0, 200)) } }
const browser = await chromium.launch()
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
page.on('pageerror', e => errors.push('page error: ' + e.message.slice(0, 250)))
page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text().slice(0, 250)))
const U = process.env.WEB, t = { timeout: 30000 }
const seen = name => page.getByText(name, { exact: true }).first().waitFor(t)
await page.goto(U, { waitUntil: 'domcontentloaded', timeout: 60000 }); await page.waitForTimeout(4000)
await page.screenshot({ path: `${OUT}/0-start.png` })
console.log('     host.copy in this console:', await page.evaluate(async () => { const s = [...document.scripts].map(x => x.src).filter(Boolean); for (const u of s) if (/onGone/.test(await (await fetch(u)).text())) return 'found'; return 'not in the first scripts' }))
for (const [name, screen, rows, next] of [['State', 'ext:state-manager', ['orders', 'customers'], 'fresh'], ['Kanban', 'ext:kanban-board', ['Paint the fence', 'Buy blue paint'], 'Wash the brushes']]) {
  console.log('    ', name, 'opens in the console:', call('ade::workspace::open', { screen, placement: 'new-tab' }).slice(0, 160).replaceAll('\n', ' '))
  for (const r of rows) await check(`${name}: "${r}" is shown`, () => seen(r))
  await page.waitForTimeout(800); await page.screenshot({ path: `${OUT}/${name}-1.png` })
  await page.reload({ waitUntil: 'domcontentloaded' })
  for (const r of rows) await check(`${name}: "${r}" is shown after a reload`, () => seen(r))
  await check(`${name}: nothing says "Updating…"`, async () => { if (await page.getByText('Updating…').count()) throw new Error('it does') })
  if (name === 'State') call('state::set', { scope: next, key: 'k', value: 1 }); else call('kanban::ticket::create', { title: next })
  await check(`${name}: what's new appears by itself ("${next}")`, () => seen(next))
  await page.screenshot({ path: `${OUT}/${name}-2.png` })
  const kept = await page.evaluate(async () => ({ databases: (await indexedDB.databases()).map(d => d.name), keys: Object.keys(localStorage) }))
  console.log('     kept in the browser:', JSON.stringify(kept).slice(0, 400))
}
console.log(`errors in the browser: ${errors.length}`); for (const e of new Set(errors)) console.log('   ', e)
await browser.close(); console.log(bad ? `${bad} RED` : 'ALL OK'); process.exit(bad ? 1 : 0)
