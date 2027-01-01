// The Usage page in a running console while accounts change somewhere else. Made-up accounts;
// this script stands in for the harness.
import { mkdirSync } from 'node:fs'
import { registerWorker } from 'iii-sdk'
import { chromium } from 'playwright-core'

const pictures = process.argv[2]
mkdirSync(pictures, { recursive: true })
const iii = registerWorker('ws://127.0.0.1:27630')
const call = (function_id, payload) => iii.call({ function_id, payload, timeoutMs: 8000 })
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (what, done, ms = 20000) => {
  const last = Date.now() + ms
  for (;;) {
    try { const value = await done(); if (value) return value } catch {}
    if (Date.now() > last) throw new Error(`never happened: ${what}`)
    await pause(150)
  }
}
const same = (what, is, wanted) => {
  console.log(what, JSON.stringify(is))
  if (JSON.stringify(is) !== JSON.stringify(wanted)) throw new Error(`${what}: wanted ${JSON.stringify(wanted)}`)
}

let accounts = []
const asked = { list: 0, read: 0 }
const answer = () => ({
  harnesses: accounts.length === 0 ? [] : [{
    id: 'claude-code',
    name: 'Claude Code',
    accounts: accounts.map(([id, name, used]) => ({ id, name, usage: { as_of_ms: Date.now(), windows: [{ kind: 'five_hour', used_percent: used, resets_at_ms: Date.now() + 7_200_000 }] } })),
  }],
})
iii.registerFunction('harness::accounts::list', async () => { asked.list += 1; return answer() })
iii.registerFunction('harness::accounts::usage::read', async () => { asked.read += 1; return answer() })
iii.registerFunction('harness::accounts::on-changed', async (event) => event)
const changed = (change) => call('harness::accounts::on-changed', { revision: `${Math.random()}`, harness: 'claude-code', change })

await until('the worker answers', () => call('usage::report', {}))
await until('the console opens the page', () => call('ade::workspace::open', { screen: 'ext:usage', activate: true }), 60000)
const browser = await chromium.launch()
const problems = []
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 })).newPage()
  page.on('pageerror', (e) => problems.push(e.message))
  await page.goto('http://127.0.0.1:27631/')
  const root = page.locator('.usage-ui-content')
  await root.waitFor({ timeout: 30000 })
  await until('the list was read', () => asked.list > 0)
  await pause(1500)
  const rows = async () => (await root.locator('.usage-ui-limits li').allInnerTexts()).map((text) => `${text.split('\n')[0]} ${/\d+%/.exec(text)?.[0]}`)
  same('no account', await root.locator('.usage-ui-limits').count(), 0)

  accounts = [['a', 'Work', 30]]
  await changed('accounts')
  await until('the first account shows', async () => (await rows()).length === 1, 8000)
  same('signed in elsewhere', await rows(), ['Claude Code · Work 30%'])

  accounts = [['a', 'Work', 80], ['b', 'Personal', 5]]
  await changed('usage')
  await until('the second one shows', async () => (await rows()).length === 2, 8000)
  same('used more, and a second one', await rows(), ['Claude Code · Work 80%', 'Claude Code · Personal 5%'])
  await page.screenshot({ path: `${pictures}/follow.png` })

  const before = asked.list
  await Promise.all(Array.from({ length: 10 }, () => changed('usage')))
  await pause(2000)
  console.log('ten changes at once: the list was read', asked.list - before, 'times')
  if (asked.list === before || asked.list - before > 10) throw new Error('not followed')
  same('the providers were asked', asked.read, 0)
  await root.getByRole('button', { name: 'Read now' }).click()
  await until('Read now asks them', () => asked.read === 1, 8000)

  await page.goto('about:blank')
  await pause(2000)
  const closed = asked.list
  await changed('accounts')
  await pause(1500)
  same('lists read after the page was closed', asked.list - closed, 0)
  same('errors on the page', problems, [])
} finally {
  await browser.close()
}
process.exit(0)
