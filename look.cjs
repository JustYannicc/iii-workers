// look.cjs PORT OUT: opens the try console, clicks a chat, sends a message, takes pictures, lists outside hosts and page errors
const { chromium } = require(process.env.PW)
;(async () => {
  const [port, out] = process.argv.slice(2); const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await c.newPage(); const hosts = new Set(); const errs = []
  p.on('request', (r) => { const h = new URL(r.url()).host; if (h && !h.startsWith('127.0.0.1')) hosts.add(h) }); p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)))
  const shot = (n) => p.screenshot({ path: `${out}/${n}.png` }); const step = async (n, f) => { try { await f(); await shot(n); console.log('ok', n) } catch (e) { await shot(n + '-failed'); console.log('FAILED', n, String(e).split('\n')[0].slice(0, 200)) } }
  p.setDefaultTimeout(8000)
  await step('1-open', async () => { await p.goto(`http://127.0.0.1:${port}/`); await p.waitForTimeout(3500) })
  await step('2-chat', async () => { await p.getByText('Count the cart in cents').first().click(); await p.waitForTimeout(1500) })
  await step('3-sent', async () => { const box = p.locator('textarea, [contenteditable=true]').last(); await box.click(); await p.keyboard.type('Compare them in a table'); await p.keyboard.press('Enter'); await p.waitForTimeout(6000) })
  await step('4-traces-by-address', async () => { await p.goto(`http://127.0.0.1:${port}/#/traces-v2`); await p.getByRole('heading', { name: 'Traces' }).first().waitFor(); await p.waitForTimeout(3000) })
  await step('5-traces-after-a-reload', async () => { await p.reload(); await p.getByRole('heading', { name: 'Traces' }).first().waitFor(); await p.waitForTimeout(3000) })
  console.log('hosts', [...hosts], 'errors', errs); await b.close()
})()
