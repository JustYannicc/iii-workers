// What both tries need: a console in a real browser, and the functions behind it.
import { chromium } from '@playwright/test'
import { registerWorker } from 'iii-sdk'

const [url, pageUrl, modelUrl, pictures] = process.argv.slice(2)
if (!/^ws:\/\/(127\.0\.0\.1|localhost):/.test(url ?? '')) throw new Error('a scratch engine on this machine only')
export const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const iii = registerWorker(url, { workerName: 'try' })
export const call = (function_id, payload, timeoutMs = 40_000) => iii.call({ function_id, payload, timeoutMs })
export const until = async (what, ms = 30_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve(what()).catch(() => false)) return Date.now() - t; await wait(100) } return null }
export const failing = (fail) => fetch(`${modelUrl}/control`, { method: 'POST', body: JSON.stringify({ fail }) })
setTimeout(() => { console.log('gave up after 9 minutes'); process.exit(1) }, 540_000)

/** `full`: nobody asks before a function runs. `manual`: the person is asked. */
export const gate = async (default_mode) => {
  const id = 'default-approval-gate'
  let value
  for (let i = 0; i < 60 && !value; i++) value = (await call('configuration::get', { id }).catch(() => wait(1_000)))?.value
  await call('configuration::set', { id, value: { ...value, default_mode } })
  await wait(1_000)
}
await gate('full')

const browser = await chromium.launch()
export const page = await (await browser.newContext({ viewport: { width: 1180, height: 760 }, deviceScaleFactor: 2, colorScheme: 'dark' })).newPage()
page.setDefaultTimeout(20_000)
/** The browser's connection, for a try that cuts it: both ends, or the engine waits for a browser that is gone. */
export const wire = { away: false, drop: null, dropped: 0, sockets: new Set() }
export const leave = () => { wire.away = true; for (const s of wire.sockets) s.close({ code: 1011, reason: 'away' }).catch(() => {}); wire.sockets.clear() }
export const back = () => { wire.away = false }
if (/try-break/.test(process.argv[1])) await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
  if (wire.away) return void socket.close({ code: 1011, reason: 'away' })
  const server = socket.connectToServer()
  wire.sockets.add(socket).add(server)
  server.onMessage((data) => {
    const head = String(data).slice(0, 4_000)
    // The call has arrived, its answer never does.
    if (wire.drop && head.includes('"invocationresult"') && head.includes(`"function_id":"${wire.drop}"`)) { wire.drop = null; wire.dropped++; return leave() }
    if (!wire.away) socket.send(data)
  })
  socket.onMessage((data) => { if (!wire.away) server.send(data) })
})
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message.slice(0, 200)))
await page.goto(pageUrl, { timeout: 60_000 })
export const composer = page.getByLabel('message composer')
await composer.waitFor()
export const button = (name) => page.getByRole('button', { name })
export const picture = async (name) => { await wait(500); await page.screenshot({ path: `${pictures}/${name}.png` }) }
export const newChat = async () => {
  await button(/^new chat/i).first().click()
  await page.locator('[data-message-role="user"]').first().waitFor({ state: 'hidden' })
}
export const say = async (text) => {
  await composer.click()
  await composer.pressSequentially(text, { delay: 3 })
  // Not Enter: a `::` in the text opens a list of functions, which takes that key.
  await button(/^send( message)?$/i).click()
}
export const said = (who) => page.locator(`[data-message-role="${who}"]`).allInnerTexts()
/** The newest chat of the person's, as the session worker has it. */
export const newest = async () => {
  const { sessions } = await call('session::list', { limit: 50 })
  return sessions.filter((s) => !s.parent_session_id).sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0]
}
let bad = 0
export const check = (what, ok, more = '') => { if (!ok) bad++; console.log(`${ok ? 'ok ' : 'BAD'} | ${what}${more === '' ? '' : ` | ${more}`}`) }
export const step = async (name, run) => {
  try { await run() } catch (e) { check(name, false, String(e.message).split('\n')[0].slice(0, 200)); await picture(`${name.replace(/\W+/g, '-')}-failed`).catch(() => {}) }
}
export const end = async () => { await browser.close(); console.log(bad ? `${bad} things are bad` : 'all good'); process.exit(bad ? 1 : 0) }
