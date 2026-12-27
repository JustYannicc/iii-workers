import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'multi-turn-traces', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(400_000)
const PICS = process.env.TRY_PICS as string
const say = (...w: unknown[]) => console.log('TRY', ...w.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))))
const line = '[data-fold-line] button'

test('a real turn: seen while it runs, one line when it is over, the same after a reload', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true }); const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message))
  await openSession(page, stack); const done = stack.waitForTurnCompleted(); await stack.send()
  let live = false; for (let k = 0; k < 100 && !live; k++) { live = (await page.locator('[data-message-role="function-call"]').count()) > 0; await page.waitForTimeout(50) }
  say('the call was seen while it ran', live); say('turn', await done)
  const answer = page.locator('[data-message-role="assistant"]', { hasText: 'recorded once' }); await expect(answer).toBeVisible()
  await expect(page.locator(line)).toHaveCount(1, { timeout: 15_000 }); say('the line says', await page.locator(line).innerText()); await page.waitForTimeout(600)
  expect(await page.locator('[data-message-role="function-call"]').count()).toBe(0); await page.screenshot({ path: `${PICS}/turn-closed.png` })
  await page.locator(line).click(); await expect(page.locator('[data-message-role="function-call"]')).toHaveCount(1); await page.screenshot({ path: `${PICS}/turn-open.png` })
  // A reload starts on a new, empty chat, with the fold and without it; the chat is opened again by its row.
  const again = async (name: string) => {
    await page.reload(); await expect(page.locator('[data-chat-session-id]')).toHaveCount(1, { timeout: 30_000 }); await expect(page.getByRole('button', { name: `open ${stack.ready.session.title}`, exact: true })).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(3000)
    say(name, 'right after the reload it is the same chat:', (await page.locator('[data-chat-session-id]').getAttribute('data-chat-session-id')) === stack.ready.session.id, 'rows', await page.locator('[data-message-role]').count()); await page.screenshot({ path: `${PICS}/${name}-raw.png` })
    await page.getByRole('button', { name: `open ${stack.ready.session.title}`, exact: true }).getByText(stack.ready.session.title, { exact: true }).click({ position: { x: 4, y: 4 } })
    await expect(answer).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(600); await page.screenshot({ path: `${PICS}/${name}-opened.png` })
  }
  await again('folded'); await expect(page.locator(line)).toHaveCount(1); expect(await page.locator('[data-message-role="function-call"]').count()).toBe(0)
  await page.locator(line).click(); await expect(page.locator('[data-message-role="function-call"]')).toHaveCount(1); await expect(answer).toBeVisible()
  await page.evaluate(() => localStorage.setItem('iii-fold-turns', 'off')); await again('switched-off'); await expect(page.locator('[data-message-role="function-call"]')).toHaveCount(1); await expect(page.locator(line)).toHaveCount(0)
  await page.evaluate(() => localStorage.removeItem('iii-fold-turns')); say('page errors', errors); expect(errors).toEqual([])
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
  for (let k = 0, still = 0; k < 500 && still < 25; k++) { for (const x of (await list.innerText()).match(/(ANSWER|NOTE|Question) \d+/g) ?? []) all.add(x); const before = await list.evaluate((l) => l.scrollTop); await page.mouse.wheel(0, -400); await page.waitForTimeout(80); still = (await list.evaluate((l) => l.scrollTop)) === before ? still + 1 : 0 }
  await page.screenshot({ path: `${PICS}/long-top.png` })
  const missing = answers.filter((a) => !all.has(a.slice(0, -1))); say('answers', answers.length, 'missing', missing, 'notes seen', [...all].filter((x) => x.startsWith('NOTE')).length, 'questions', [...all].filter((x) => x.startsWith('Question')).length, 'page errors', errors)
  expect(missing).toEqual([]); expect(errors).toEqual([])
})
