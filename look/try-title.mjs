// The browser's tab and its history name the open chat.
import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'
const url = process.env.PAGE_URL
const engine = `ws://127.0.0.1:${Number(new URL(url).port) - 3}`
const call = (fn, args) => JSON.parse(execFileSync(process.env.III_BIN, ['call', '--engine', engine, fn, '--json', JSON.stringify(args)], { encoding: 'utf8', timeout: 15_000 }))
let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(44), JSON.stringify(v)) }
for (const [id, title] of [['pier', 'Paint the pier'], ['ropes', 'Order new ropes']]) {
  call('session::ensure', { session_id: `title-${id}`, title, metadata: { surface: 'console', title_manual: true } })
  call('session::append', { session_id: `title-${id}`, message: { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: Date.now() } })
}
const browser = await chromium.launch(), p = await browser.newPage({ viewport: { width: 1280, height: 860 } })
const becomes = async (n, want) => { await p.waitForFunction((t) => document.title === t, want, { timeout: 8_000 }).catch(() => {}); const now = await p.title(); check(n, now === want, now) }
await p.goto(url, { timeout: 90_000 }); await p.getByLabel('message composer').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(2000)
await p.getByLabel('open Paint the pier').first().click(); await becomes('an open chat', 'Paint the pier - iii ADE')
await p.getByLabel('open Order new ropes').first().click(); await becomes('another one', 'Order new ropes - iii ADE')
call('session::set-meta', { session_id: 'title-ropes', title: 'Ropes, done' }); await becomes('renamed elsewhere', 'Ropes, done - iii ADE')
await p.getByRole('button', { name: /^new chat/i }).first().click(); await becomes('a chat not begun', 'iii ADE')
await browser.close(); process.exit(bad ? 1 : 0)
