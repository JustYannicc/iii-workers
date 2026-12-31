// One picture of each of the chat's layouts, with a made-up conversation, in a wide window.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const U = 'http://127.0.0.1:27633/', OUT = process.argv[2], ENTRY = 'console-chat-layout', TITLE = 'Find the broken crane'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', 'ws://127.0.0.1:27630', f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }) || 'null')
call('configuration::ensure', { id: ENTRY, name: 'Chat layout', description: 'Which look is drawn', initial_value: null, metadata: { iii_console: 'part' }, schema: { type: ['string', 'null'], pattern: '^(ade:|[^\\s/:]+/)[a-z][a-z0-9-]*$', maxLength: 200, default: null } })
const said = (role, text, at) => ({ role, timestamp: at, content: [{ type: 'text', text }], ...(role === 'assistant' ? { stop_reason: 'end', model: 'gpt-6.3-astra', provider: 'openai' } : {}) })
const TALK = [
  ['user', 'One of the three cranes stood still last night. Which one, and since when?'],
  ['assistant', 'It was the green one, since 02:14.\n\n| Crane | Quay | Last move | State |\n|---|---|---|---|\n| Red | North | 06:58 | works |\n| Blue | South | 06:41 | works |\n| Green | East | 02:14 | stands still |\n\nThe [log of the harbour](https://harbour.example/log) names a blown fuse as the reason.'],
  ['user', 'Write me a check that tells me right away next time.'],
  ['assistant', 'This one looks at every crane once a minute:\n\n```ts\nconst still = cranes.filter((crane) => Date.now() - crane.lastMove > 15 * 60_000)\nif (still.length > 0) notify(`Standing still: ${still.map((crane) => crane.name).join(", ")}`)\n```\n\n1. It takes each crane\'s last move.\n2. After 15 minutes without one it writes to you, with the crane\'s name.\n\nThe [handbook](https://harbour.example/handbook) says 15 minutes is the longest usual break.'],
]
for (const title of ['Plan the harbour tour', 'Release notes for 2.4', 'Colours for the winter sale']) { const { session_id } = call('session::create', { title, kind: 'user', metadata: {} }); call('session::append', { session_id, message: said('user', title, Date.now() - 7_200_000) }) }
const { session_id } = call('session::create', { title: TITLE, kind: 'user', metadata: {} })
TALK.forEach(([role, text], i) => call('session::append', { session_id, message: said(role, text, Date.now() - (TALK.length - i) * 60000) }))
const browser = await chromium.launch(), errors = []
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'dark', deviceScaleFactor: 2 })).newPage(); page.setDefaultTimeout(30000); page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
const shot = async (name) => { await page.mouse.move(1595, 995); await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/${name}.png` }) }
let failed = false
try {
  await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
  const row = page.getByRole('button', { name: new RegExp(`^open ${TITLE}`) }).first(); await row.waitFor({ timeout: 180000 }); await row.click(); await page.getByText('longest usual break').first().waitFor()
  // The chat alone: the page beside it goes.
  await page.getByRole('button', { name: 'close panel' }).last().click(); await page.waitForTimeout(800)
  const button = page.locator('[data-context-pane-button]').first()
  const open = async (yes) => { if ((await button.getAttribute('aria-expanded') === 'true') !== yes) await button.click(); await page.waitForTimeout(500) }
  const choose = async (key) => { call('configuration::set', { id: ENTRY, value: key }); await page.waitForFunction((k) => JSON.parse(localStorage.getItem('iii-part:console-chat-layout') ?? '{}').choice === k, key); await page.waitForTimeout(500) }
  await choose('ade:beside'); await open(true); await shot('1-as-it-is')
  await choose('ade:below'); await open(true); await shot('2-panel-below')
  await choose('ade:reading'); await open(false); await shot('3-only-the-conversation'); await open(true); await shot('4-only-the-conversation-panel-open')
} catch (e) { failed = true; console.log('FAILED', String(e.message).slice(0, 400)); await page.screenshot({ path: `${OUT}/stopped-here.png` }).catch(() => {}) }
console.log('page errors:', errors.join(' | ') || 'none'); await browser.close(); process.exit(failed || errors.length ? 1 : 0)
