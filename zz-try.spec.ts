import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'multi-turn-traces', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(400_000)
test.beforeEach(async ({ page }) => { if (process.env.TRY_NAME === 'v2-off') await page.addInitScript(() => localStorage.setItem('iii-fold-turns', 'off')) })
const NAME = process.env.TRY_NAME as string, FOLDS = NAME === 'v2'
const PICS = `${process.env.TRY_PICS}/${NAME}-${Date.now()}`
const say = (...w: unknown[]) => console.log('TRY', NAME, ...w.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))))
const line = '[data-fold-line] button'

test('a real turn: seen while it runs, one line when it is over, the same after a reload', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true }); const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message))
  await openSession(page, stack); const done = stack.waitForTurnCompleted(); await stack.send()
  let live = false; for (let k = 0; k < 100 && !live; k++) { live = (await page.locator('[data-message-role="function-call"]').count()) > 0; await page.waitForTimeout(50) }
  say('the call was seen while it ran', live); say('turn', await done)
  const answer = page.locator('[data-message-role="assistant"]', { hasText: 'recorded once' }); await expect(answer).toBeVisible()
  await page.waitForTimeout(1500); await page.screenshot({ path: `${PICS}/turn-over.png` })
  const calls = page.locator('[data-message-role="function-call"]')
  if (FOLDS) { await expect(page.locator(line)).toHaveCount(1); say('the line says', await page.locator(line).innerText()); expect(await calls.count()).toBe(0); await page.locator(line).click(); await expect(calls).toHaveCount(1) }
  else { expect(await page.locator(line).count()).toBe(0); expect(await calls.count()).toBe(1) }
  // iii itself opens a new chat after a reload (#2822 changes that), so what it opened is written down and the chat is opened by its row.
  for (const round of [1, 2, 3]) {
    await page.evaluate(() => localStorage.removeItem('iii-email-prompt')); await page.reload(); const row = page.getByRole('button', { name: `open ${stack.ready.session.title}`, exact: true }); await row.waitFor({ timeout: 30_000 }); await page.waitForTimeout(5000)
    say('reload', round, 'same chat without a click', (await page.locator('[data-chat-session-id]').first().getAttribute('data-chat-session-id')) === stack.ready.session.id, 'answer there', await answer.isVisible())
    // The title slides while the mouse is on it, and a click on its start misses it then.
    await page.mouse.move(700, 300); await page.waitForTimeout(700)
    await row.getByText(stack.ready.session.title, { exact: true }).click({ position: { x: 4, y: 4 } }); await expect(answer).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(800); await page.screenshot({ path: `${PICS}/reload-${round}.png` })
    expect(await calls.count()).toBe(FOLDS ? 0 : 1); expect(await page.locator(line).count()).toBe(FOLDS ? 1 : 0)
  }
  say('page errors', errors); expect(errors).toEqual([])
})

test('a long chat as Claude Code writes it: background work wakes it, older pages, every answer there', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true }); const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message))
  const session_id = stack.ready.session.id; let t = Date.now() - 50_000_000, n = 0; const answers: string[] = []
  const put = (entry_id: string, message: Record<string, unknown>) => stack.invoke('session::append', { session_id, entry_id, message: { timestamp: (t += 1000), ...message } })
  const said = (text: string, stop_reason: string, more: unknown[] = []) => ({ role: 'assistant', stop_reason, model: 'made-up', provider: 'claude-code', error_message: null, usage: null, content: [{ type: 'text', text }, ...more] })
  const work = async (steps: number) => { for (let k = 0; k < steps; k++) { const id = `call_${++n}`
    await put(`cc_msg_${n}`, said(`NOTE ${n}: next file.`, 'function_call', [{ type: 'function_call', id, function_id: 'shell::exec', arguments: { command: `cat ${n}` } }]))
    await put(`cc_res_${n}`, { role: 'function_result', function_call_id: id, function_id: 'shell::exec', content: [{ type: 'text', text: 'ok' }], details: {}, is_error: n % 17 === 0 }) }
    const a = `ANSWER ${answers.length + 1}.`; answers.push(a); await put(`cc_end_${answers.length}`, said(`${a} It works, and this is what I found.`, 'end')) }
  for (let i = 1; i <= 18; i++) { await put(`e_idem_msg-${i}`, { role: 'user', content: [{ type: 'text', text: `Question ${i}` }] }); await work(2 + (i % 5))
    if (i % 3 === 0) { await put(`e_idem_cc_wake_${i}`, { role: 'custom', custom_type: 'notice', content: [{ type: 'text', text: 'Background work finished' }], details: { reason: 'info', message: 'Background work finished' } }); await work(2) } }
  await openSession(page, stack); await expect(page.getByText(`ANSWER ${answers.length}.`)).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(1500); await page.screenshot({ path: `${PICS}/long-end.png` })
  const list = page.locator('[data-message-list]'); const box = (await list.boundingBox())!; await page.mouse.move(box.x + box.width / 2, box.y + 200); const all = new Set<string>()
  // Without a pause: how long the longest one was is written down, and what the top looked like on the way.
  let last = performance.now(), gap = 0
  for (let k = 0, still = 0; k < 900 && still < 40; k++) { for (const x of (await list.innerText()).match(/(ANSWER|NOTE|Question) \d+/g) ?? []) all.add(x); const before = await list.evaluate((l) => l.scrollTop); await page.mouse.wheel(0, -400); const now = performance.now(); if (k > 0) gap = Math.max(gap, now - last); last = now; await page.waitForTimeout(60); still = (await list.evaluate((l) => l.scrollTop)) === before ? still + 1 : 0 }
  say('longest pause between two turns of the wheel, ms', Math.round(gap))
  await page.screenshot({ path: `${PICS}/long-top.png` })
  const missing = answers.filter((a) => !all.has(a.slice(0, -1))); say('answers', answers.length, 'missing', missing, 'notes seen', [...all].filter((x) => x.startsWith('NOTE')).length, 'questions', [...all].filter((x) => x.startsWith('Question')).length, 'page errors', errors)
  expect(missing).toEqual([]); expect(errors).toEqual([])
})
