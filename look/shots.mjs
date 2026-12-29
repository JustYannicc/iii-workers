import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const shots = process.env.SHOTS, page = 'http://127.0.0.1:4199/look-list/index.html'
mkdirSync(shots, { recursive: true })
const b = await chromium.launch(); let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(44), JSON.stringify(v)) }
let heights
for (const [name, q, w] of [['dark', '', 274], ['light', 'theme=light', 274], ['default', 'width=220', 220], ['narrow', 'width=170', 170], ['compact', 'rows=compact', 274], ['phone', 'width=390', 390]]) {
  const c = await b.newContext({ viewport: { width: w, height: name === 'compact' ? 360 : 700 }, deviceScaleFactor: 2, colorScheme: name === 'light' ? 'light' : 'dark', ...(name === 'phone' ? { hasTouch: true, isMobile: true } : {}) })
  const p = await c.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  await p.goto(`${page}?${q}`); await p.locator('[data-conversation-id]').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(600)
  const rows = await p.locator('[data-conversation-id]').evaluateAll((l) => l.map((r) => {
    const o = r.getBoundingClientRect()
    const badges = [...r.querySelectorAll('[data-linked-badge]')].map((x) => {
      const box = x.getBoundingClientRect(), text = x.querySelector('.truncate'), num = x.querySelector('.linked-badge__checks')
      return { says: x.getAttribute('aria-label'), text: text?.innerText, cut: text ? text.scrollWidth > text.clientWidth : null, number: num && num.getClientRects().length ? num.innerText : '', dot: x.querySelector('.rounded-full')?.className.match(/bg-[a-z-]+|pulse-dot/g)?.join(' ') ?? '', inside: box.right <= o.right + 1 }
    })
    return { id: r.dataset.conversationId, height: Math.round(o.height), badges }
  }))
  for (const r of rows) console.log('   ', name, r.id, r.height, JSON.stringify(r.badges.map(({ says, ...x }) => x)))
  const all = rows.flatMap((r) => r.badges)
  check(`${name}: eight rows, no errors`, rows.length === 8 && errors.length === 0, errors)
  check(`${name}: every badge is in its row`, all.every((x) => x.inside), all.filter((x) => !x.inside))
  const own = Object.fromEntries(rows.map((r) => [r.id, r.height]))
  check(`${name}: checks add no height`, own.running === own.merged, own)
  if (name === 'dark') for (const r of rows) console.log('    says', r.id, r.badges.map((x) => x.says).join(' | '))
  if (['compact', 'narrow'].includes(name)) check(`${name}: the dot alone`, all.every((x) => x.number === ''), all.map((x) => x.number))
  await p.screenshot({ path: `${shots}/${name}.png` })
  if (name === 'dark') {
    await p.setViewportSize({ width: 700, height: 700 })
    await p.locator('[data-conversation-id="both"] [data-linked-badge]').hover(); await p.waitForTimeout(1200)
    await p.screenshot({ path: `${shots}/list.png` })
  }
  await c.close()
}
await b.close(); process.exit(bad ? 1 : 0)
