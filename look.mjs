// A worker's theme in a running console: offered, chosen, after a reload without a flicker, and with the worker away.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2], AWAY = process.argv[3] === 'away-card'
mkdirSync(OUT, { recursive: true })
const start = () => spawn('node', ['looks-worker.mjs'], { env: { ...process.env, III_URL: E, III_ENGINE_WS_URL: E }, stdio: 'inherit' })
let worker = start()
process.on('exit', () => worker.kill('SIGINT'))
const failed = [], noise = new Set()
const check = async (what, wait) => { try { await wait; console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const is = (what, yes, seen) => { if (yes) console.log('ok    ', what); else { failed.push(what); console.log('FAILED', what, JSON.stringify(seen)) } }
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', deviceScaleFactor: 2 })
// Every theme the page has had since it began to load, and its colour in each frame.
await context.addInitScript(() => {
  window.seen = []
  const note = () => { const r = document.documentElement; if (!r) return; const now = `${r.dataset.themeId ?? 'iii'} ${r.style.getPropertyValue('--background') || '-'}`; if (window.seen.at(-1) !== now) window.seen.push(now) }
  const frame = () => { if (document.body) note(); requestAnimationFrame(frame) }
  requestAnimationFrame(frame)
})
const page = await context.newPage()
page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 160)))
const group = (name) => page.getByRole('radiogroup', { name })
const card = (name) => group('Dark theme').getByRole('radio', { name })
const theme = () => page.evaluate(() => [document.documentElement.dataset.themeId ?? 'iii', getComputedStyle(document.body).backgroundColor])
const settings = async () => { await page.goto(`${U}#/configuration`, { waitUntil: 'domcontentloaded' }); await page.reload(); await group('Dark theme').waitFor({ timeout: 180000 }); await group('Dark theme').evaluate((el) => el.scrollIntoView({ block: 'center' })) }
try {
  await settings()
  await check('Dusk stands among the dark themes, with the name of its worker', card(/Dusk.*from looks/s).waitFor({ timeout: 40000 }))
  is('and not among the light ones', (await group('Light theme').getByRole('radio', { name: /Dusk/ }).count()) === 0)
  const before = await theme()
  await page.screenshot({ path: `${OUT}/1-offered.png` })
  await card(/Dusk/).click(); await page.mouse.move(5, 895); await page.waitForTimeout(600)
  const chosen = await theme()
  is('chosen: the page has its colours', chosen[0] === 'looks/dusk' && chosen[1] !== before[1], [before, chosen])
  await check('and its card is the chosen one', group('Dark theme').locator('[aria-checked="true"]', { hasText: 'Dusk' }).waitFor({ timeout: 5000 }))
  await page.screenshot({ path: `${OUT}/2-chosen.png` })
  await settings(); await card(/Dusk/).waitFor({ timeout: 40000 }); await page.waitForTimeout(1500)
  const reload = await page.evaluate(() => window.seen)
  is('after a reload it was never anything else, from the first frame on', reload.length === 1 && reload[0].startsWith('looks/dusk'), reload)
  await page.goto(U); await page.reload(); await page.waitForTimeout(4000); await page.screenshot({ path: `${OUT}/3-chat.png` })
  worker.kill('SIGINT'); await page.waitForTimeout(3000)
  await settings(); await page.waitForTimeout(6000)
  const away = await page.evaluate(() => window.seen)
  is('with the worker away it stays', away.length === 1 && away[0].startsWith('looks/dusk'), away)
  await page.screenshot({ path: `${OUT}/4-worker-away.png` })
  if (AWAY) await check('and Settings says that its worker is away', group('Dark theme').locator('[aria-checked="true"]', { hasText: /Dusk.*away/s }).waitFor({ timeout: 5000 }))
  await card(/^Grove/).click(); await page.mouse.move(5, 895); await page.waitForTimeout(500)
  is('another one can be chosen', (await theme())[0] === 'grove', await theme())
  await card(/^iii/).click(); await page.waitForTimeout(500)
  is("and iii's own look", (await theme())[0] === 'iii', await theme())
  is('nothing of it is left in the browser', await page.evaluate(() => !Object.keys(localStorage).some((k) => k.includes('iii-worker-colors'))))
} catch (e) { failed.push(String(e.message).slice(0, 400)); await page.screenshot({ path: `${OUT}/stopped-here.png` }).catch(() => {}) }
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
