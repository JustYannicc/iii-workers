// How messages are drawn, in a running console with made-up chats: three looks of the console's and three of a worker.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2], ENTRY = 'console-chat-message'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }) || 'null')
// The released ADE worker doesn't have the entry yet: the same one as parts.rs.
call('configuration::ensure', { id: ENTRY, name: 'Messages', description: 'Which look is drawn', initial_value: null, metadata: { iii_console: 'part' }, schema: { type: ['string', 'null'], pattern: '^(ade:|[^\\s/:]+/)[a-z][a-z0-9-]*$', maxLength: 200, default: null } })
const start = () => spawn('node', ['worker.mjs'], { env: { ...process.env, III_URL: E }, stdio: 'ignore' })
let worker = start(); process.on('exit', () => worker.kill('SIGINT'))
const said = (role, text, at) => ({ role, timestamp: at, content: [{ type: 'text', text }], ...(role === 'assistant' ? { stop_reason: 'end', model: 'gpt-6.3-astra', provider: 'openai' } : {}) })
const TITLE = 'How the harbour works', TALK = [
  ['user', 'How many cranes does the harbour have, and which one is **out of order**?'],
  ['assistant', 'It has three cranes.\n\n| Crane | Where | State |\n|---|---|---|\n| Red | North quay | works |\n| Blue | South quay | works |\n| Green | East quay | out of order |\n\nThe chart shows the last week: ![load per crane](https://pictures.invalid/chart.png)'],
  ['user', 'Write me the check that finds it.'],
  ['assistant', 'This one looks at each crane once:\n\n```ts\nconst broken = cranes.filter((crane) => crane.state !== "works" && crane.lastRun < Date.now() - 86_400_000)\nconsole.log(broken.map((crane) => crane.name).join(", "))\n```\n\n1. It reads the state.\n2. It leaves out those that ran today.'],
  ['user', 'Thanks'], ['assistant', 'Gladly.'],
]
const { session_id } = call('session::create', { title: TITLE, kind: 'user', metadata: {} })
TALK.forEach(([role, text], i) => call('session::append', { session_id, message: said(role, text, Date.now() - (TALK.length - i) * 60000) }))
const failed = []
const is = (what, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', what, more); if (!ok) failed.push(what) }
const gone = async (what, wait) => { try { await wait; is(what, true) } catch (e) { is(what, false, String(e.message).split('\n')[0]) } }
const browser = await chromium.launch()
const WORDS = ['How many cranes does the harbour have', 'It has three cranes.', 'Write me the check that finds it.', 'This one looks at each crane once', 'Thanks', 'Gladly.']
try {
  const page = await (await browser.newContext({ viewport: { width: 700, height: 900 }, colorScheme: 'dark' })).newPage(); page.setDefaultTimeout(20000)
  page.on('console', (m) => m.text().startsWith('SCROLL') && console.log(m.text()))
  call('configuration::set', { id: ENTRY, value: 'ade:close' })
  await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
  const row = page.getByRole('button', { name: new RegExp(`^open ${TITLE}`) }).first()
  await row.waitFor({ timeout: 60000 }).catch(() => page.getByRole('button', { name: /chats|back/i }).first().click().catch(() => {}))
  await row.click(); await page.getByText('Gladly.').first().waitFor()
  const list = page.locator('[data-message-list]').first()
  const choose = async (key) => { call('configuration::set', { id: ENTRY, value: key }); await page.waitForFunction((k) => JSON.parse(localStorage.getItem('iii-part:console-chat-message') ?? '{}').choice === k, key); await page.waitForTimeout(800) }
  const say = (what) => list.evaluate((el, what) => { const edge = el.getBoundingClientRect().top; const rows = [...el.querySelectorAll('[data-message-row]')].map((r) => `${r.dataset.messageRow.slice(0, 6)}@${Math.round(r.getBoundingClientRect().top - edge)}+${Math.round(r.getBoundingClientRect().height)}`); console.log(`SCROLL ${what}: top ${el.scrollTop} of ${el.scrollHeight - el.clientHeight}, tail ${el.dataset.tailScroll}, floor ${el.firstElementChild.style.minHeight}, ${rows.join(' ')}`) }, what)
  for (const key of ['ade:bubble', 'ade:letter', 'ade:close', 'ade:bubble']) {
    await list.hover(); await page.mouse.wheel(0, -200); await page.waitForTimeout(400)
    await list.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) }); await page.waitForTimeout(600)
    await say(`before ${key}`)
    await list.evaluate((el) => {
      if (el.spied) return; el.spied = true
      const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
      Object.defineProperty(el, 'scrollTop', { configurable: true, get() { return own.get.call(this) }, set(v) { console.log(`SCROLL write ${v} from ${own.get.call(this)}: ${new Error().stack.split('\n').slice(2, 6).map((l) => l.trim().replace(/\(.*\/src\//, '(').replace(/\?[^:]*:/, ':')).join(' < ')}`); own.set.call(this, v) } })
      el.addEventListener('scroll', () => console.log(`SCROLL event ${own.get.call(el)} of ${el.scrollHeight - el.clientHeight}`))
      new MutationObserver((records) => console.log(`SCROLL drawn: ${records.length} changes, top ${own.get.call(el)} of ${el.scrollHeight - el.clientHeight}`)).observe(el, { childList: true, subtree: true })
    })
    await choose(key); await say(`after ${key}`)
  }
} catch (e) { failed.push(String(e.message).slice(0, 400)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${Date.now()}.png` }).catch(() => {}) }
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
