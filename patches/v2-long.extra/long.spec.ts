import { expect, type Page, test } from '@playwright/test'
// A made-up long chat with every pattern: opened, scrolled through, finished live, on a phone, with the switch off.
let n = 0, t = 0
const at = () => { t += 1000; return t }
const user = (content: string) => ({ id: `e_idem_msg-${++n}`, role: 'user', content, createdAt: at() })
const call = (turn: string, k: number, more = {}) => ({ id: `e_${turn}_${k}_assistant:1`, role: 'function-call', functionCallId: `c${++n}`, functionId: 'shell::run', description: `Step ${n}`, input: { command: 'x' }, output: { ok: true }, durationMs: 800, createdAt: at(), ...more })
const words = (turn: string, k: number, content: string, stopReason = 'end') => ({ id: `e_${turn}_${k}_assistant:0`, role: 'assistant', content, stopReason, createdAt: at() })
const thought = (turn: string, k: number) => ({ id: `e_${turn}_${k}_assistant:9`, role: 'thought', content: 'I think about it.', durationMs: 900, streaming: false, createdAt: at() })
const wake = () => ({ id: `e_idem_cc_wake_${++n}`, role: 'system', kind: 'notice', content: 'Background work finished', createdAt: at() })
const LONG = 'It works, and this is what I found out about it. '
const answers: string[] = []
const turn = (i: number, steps: number, name = `t${i}`) => {
  const rows: unknown[] = []
  for (let k = 1; k <= steps; k++) { if (k % 3 === 1) rows.push(thought(name, k)); if (k % 2) rows.push(words(name, k, `NOTE ${i}.${k}: I look at the next file.`, 'function_call')); rows.push(call(name, k, k === 4 && i % 5 === 0 ? { output: { error: 'no such file' } } : {})) }
  const a = `ANSWER ${i}.`; answers.push(a); rows.push(words(name, steps + 1, `${a} ${LONG.repeat(1 + (i % 7) * 3)}`)); return rows
}
const chat: any[] = []
for (let i = 1; i <= 40; i++) { chat.push(user(`Question ${i}`), ...turn(i, 2 + (i * 7) % 12)); if (i % 4 === 0) chat.push(wake(), ...turn(100 + i, 3)) }
const show = async (page: Page, messages: unknown[], props = {}) => { await page.evaluate(([m, p]) => (window as any).__show('long', m, p), [messages, props] as const) }
const open = async (page: Page) => { await page.goto('/zz-look.html?theme=dark'); await page.waitForFunction(() => (window as any).__show) }
const list = (page: Page) => page.locator('[data-message-list]')
const shot = (page: Page, what: string) => page.screenshot({ path: `/tmp/pictures/${what}.png` })
/** Everything somebody sees who scrolls from the end to the top. */
const seen = async (page: Page) => { const all = new Set<string>()
  const box = await list(page).boundingBox(); await page.mouse.move(box!.x + box!.width / 2, box!.y + 200)
  for (let k = 0; k < 400; k++) { for (const x of (await list(page).innerText()).match(/(ANSWER|NOTE) [\d.]+/g) ?? []) all.add(x); if (await list(page).evaluate((l) => l.scrollTop <= 1)) break; await page.mouse.wheel(0, -500); await page.waitForTimeout(40) }
  return all }
const missing = (all: Set<string>) => answers.filter((a) => ![...all].some((x) => x === a || x === a.replace(/\.$/, '')))

test('a long chat: every answer is seen, no step is', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 }); await open(page); await show(page, chat); await page.waitForTimeout(3000); await shot(page, 'long-end')
  await expect(page.getByText('ANSWER 140.')).toBeInViewport()
  const all = await seen(page); await shot(page, 'long-top')
  console.log('answers', answers.length, 'missing', missing(all), 'notes seen', [...all].filter((x) => x.startsWith('NOTE')).length)
  expect(missing(all)).toEqual([]); expect([...all].filter((x) => x.startsWith('NOTE'))).toEqual([])
})
test('the end of a turn, for somebody at the end and for somebody further up', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 })
  for (const up of [false, true]) {
    await open(page); const live = chat.slice(0, -8); const run = [user('And now?')], last: any[] = turn(up ? 900 : 800, 9); const all = [...live, ...run]
    await show(page, all, { turnVisualPhase: 'calling' }); await page.waitForTimeout(2500)
    for (const row of last.slice(0, -1)) { all.push(row); await show(page, [...all], { turnVisualPhase: 'calling' }); await page.waitForTimeout(60) }
    await page.waitForTimeout(500); await shot(page, up ? 'end-up-1' : 'end-1')
    const box = await list(page).boundingBox(); await page.mouse.move(box!.x + 500, box!.y + 300)
    if (up) { await page.mouse.wheel(0, -260); await page.waitForTimeout(400) }
    const before = await page.locator('[data-message-row]').evaluateAll((rows) => { const r = rows.find((x) => x.getBoundingClientRect().top > 120)!; return { id: r.getAttribute('data-message-row')!, top: r.getBoundingClientRect().top } })
    all.push(last.at(-1)); await show(page, [...all], { turnVisualPhase: 'idle' })
    const tops: number[] = []; for (let k = 0; k < 25; k++) { const h = await page.getByText(up ? 'ANSWER 900.' : 'ANSWER 800.').first().boundingBox().catch(() => null); tops.push(Math.round(h?.y ?? -1)); await page.waitForTimeout(40) }
    await page.waitForTimeout(2500); await shot(page, up ? 'end-up-2' : 'end-2'); console.log(up ? 'further up' : 'at the end', 'the answer stood at', tops.join(' '))
    if (up) { const now = await page.locator(`[data-message-row="${before.id}"]`).first().boundingBox(); console.log('the row read stood at', before.top, 'and stands at', now?.y); expect(Math.abs((now?.y ?? 9999) - before.top)).toBeLessThan(3) }
    else { await expect(page.getByText('ANSWER 800.')).toBeInViewport(); await expect(page.getByText('NOTE 800.1')).toHaveCount(0) }
  }
})
test('a phone, and the switch', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, baseURL: 'http://127.0.0.1:4190' })).newPage()
  await open(page); await show(page, chat); await page.waitForTimeout(3000); await shot(page, 'phone')
  const line = page.locator('[data-fold-line] button').last(); expect((await line.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await line.tap(); await page.waitForTimeout(700); await shot(page, 'phone-open'); await expect(page.getByText('NOTE 140.1')).toHaveCount(1)
  await page.evaluate(() => localStorage.setItem('iii-fold-turns', 'off')); await page.reload(); await page.waitForFunction(() => (window as any).__show); await show(page, chat); await page.waitForTimeout(2500)
  await expect(page.locator('[data-fold-line]')).toHaveCount(0); await shot(page, 'phone-off')
})
