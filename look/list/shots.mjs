import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const shots = process.env.SHOTS, page = 'http://127.0.0.1:4199/look-list/index.html'
const b = await chromium.launch(); let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(46), JSON.stringify(v)) }
const pics = {}
for (const [name, q, w, h] of [['dark', '', 274, 860], ['light', 'theme=light', 274, 860], ['by-project', 'by=project', 274, 900], ['only-iii', 'only=iii', 274, 860], ['compact', 'rows=compact', 274, 420], ['narrow', 'width=220', 220, 860], ['narrowest', 'width=160&by=project', 160, 900], ['phone', 'width=390', 390, 900]]) {
  const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: name === 'light' ? 'light' : 'dark', ...(name === 'phone' ? { hasTouch: true, isMobile: true } : {}) })
  const p = await c.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  await p.goto(`${page}?${q}`); await p.locator('[data-conversation-id]').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(600)
  const rows = await p.locator('[data-conversation-id]').evaluateAll((l) => l.map((r) => { const t = r.querySelector('[data-row-title]').getBoundingClientRect(), s = (r.querySelector('[data-status]') ?? r.querySelector('[data-row-time]')).getBoundingClientRect(), o = r.getBoundingClientRect(); return { id: r.dataset.conversationId, variant: r.dataset.rowVariant, height: Math.round(o.height), title: Math.round((t.width / o.width) * 100), inside: s.right <= o.right + 1 && s.left >= o.left, same: s.bottom > t.top + 2 && s.top < t.bottom - 2, says: r.querySelector('[data-status]')?.innerText ?? '' } }))
  if (name === 'compact') check('compact: the title has two thirds', rows.every((r) => r.title >= 66), rows.map((r) => [r.id, r.title]))
  else check(`${name}: no status on the title's line`, rows.length === 8 && rows.every((r) => r.variant === 'card' && !r.same), rows.map((r) => [r.id, r.height, r.title, r.says]))
  check(`${name}: every status is whole`, rows.every((r) => r.inside), rows.filter((r) => !r.inside).map((r) => r.id))
  if (name === 'dark') check('the pull request has its badge', await p.locator('[data-conversation-id="sync"]').innerText().then((t) => /482/.test(t)), await p.locator('[data-conversation-id="sync"]').innerText())
  check(`${name}: no errors`, errors.length === 0, errors)
  const shot = await p.screenshot({ path: `${shots}/${name}.png` }); pics[name] = shot.toString('base64'); await c.close()
}
const hero = readFileSync('look-list/hero.webp').toString('base64')
const p = await b.newPage({ viewport: { width: 600, height: 840 }, deviceScaleFactor: 2 })
// T3's own picture of its list, from its README, at the size it has there.
await p.setContent(`<style>body{margin:0;background:#111;color:#aaa;font:13px sans-serif;display:flex;gap:24px;padding:12px}figure{margin:0}figcaption{padding:0 0 8px 4px}div{width:274px;height:780px;overflow:hidden;border-radius:8px}</style>
<figure><figcaption>T3 Code (its own picture)</figcaption><div style="background:url(data:image/webp;base64,${hero}) -35px -90px / 1600px auto"></div></figure>
<figure><figcaption>iii, by default</figcaption><div><img width="274" src="data:image/png;base64,${pics.dark}"></div></figure>`)
await p.waitForTimeout(500); await p.screenshot({ path: `${shots}/beside-t3.png` })
await b.close(); process.exit(bad ? 1 : 0)
