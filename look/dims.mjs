import { chromium } from '@playwright/test'
// EXPECT=before: iii's main, where the boxes and the field are dimmed twice. The check is the other way round there.
const shots = process.env.SHOTS, before = process.env.EXPECT === 'before'
const b = await chromium.launch(); let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(64), JSON.stringify(v)) }
for (const theme of ['dark', 'light']) {
  const p = await b.newPage({ viewport: { width: 480, height: 900 }, deviceScaleFactor: 2, colorScheme: theme }), errors = []
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)))
  await p.goto(`http://127.0.0.1:4199/look/dims.html?theme=${theme}`); await p.locator('[data-look="skipped"] input').last().waitFor({ state: 'attached', timeout: 60_000 }); await p.waitForTimeout(800)
  // What is left of an element's own strength: every opacity from it up to the page, multiplied.
  const seen = (q) => p.evaluate((q) => { const of = (e) => { let o = 1; for (let n = e; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return Math.round(o * 1000) / 1000 }
    const r = document.querySelector(`[data-look="${q}"]`); return { words: of(r.querySelector('.harness-ui-ask-desc')), label: of(r.querySelector('.harness-ui-ask-choice')), boxes: [...r.querySelectorAll('[data-slot="checkbox"]')].map(of), field: of(r.querySelector('.harness-ui-ask-other-input')) } }, q)
  const open = await seen('open'), s = await seen('skipped')
  check(`${theme}: open, nothing is dimmed`, open.words === 1 && open.boxes.length === 3 && open.boxes.every((o) => o === 1) && open.field === 1, open)
  const once = s.boxes.length === 3 && [...s.boxes, s.field, s.label].every((o) => Math.abs(o - s.words) < 0.005) && Math.abs(s.words - 0.45) < 0.005
  check(`${theme}: skipped, ${before ? 'boxes and field are dimmed twice (main)' : 'all dimmed the same, once'}`, before ? !once : once, s)
  const field = (q) => p.evaluate((q) => { let o = 1; for (let n = document.querySelector(`[data-look="${q}"] .harness-ui-ask-other-input`); n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return Math.round(o * 1000) / 1000 }, q)
  const [textOpen, textSkipped] = [await field('text-open'), await field('text-skipped')]
  check(`${theme}: a question with only a field, skipped, ${before ? 'is dimmed twice (main)' : 'is dimmed once'}`, textOpen === 1 && Math.abs(textSkipped - (before ? 0.225 : 0.45)) < 0.005, { textOpen, textSkipped })
  check(`${theme}: no errors`, errors.length === 0, errors); await p.screenshot({ path: `${shots}/dims-${before ? 'before' : 'after'}-${theme}.png` })
}
await b.close(); process.exit(bad ? 1 : 0)
