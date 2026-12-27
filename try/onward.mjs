// Cmd+Enter in a chat that has started: sends, and the chat below opens. Both composers, side by side.
import { chromium } from '@playwright/test'
const url = process.env.PAGE_URL, shots = process.env.SHOTS
const browser = await chromium.launch(); let failed = 0
const run = async (box) => {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: 'dark', deviceScaleFactor: 2 })
  await context.addInitScript((c) => localStorage.setItem('iii-composer', c), box)
  const page = await context.newPage(); page.setDefaultTimeout(60_000)
  page.on('pageerror', (e) => { failed++; console.log(`FAIL  ${box}: exception ${e.message.slice(0, 160)}`) })
  const sends = []
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((raw) => { try { const m = JSON.parse(raw); if (m.type === 'invokefunction' && m.function_id === 'harness::send') sends.push(m.data) } catch {} server.send(raw) })
    server.onMessage((raw) => ws.send(raw))
  })
  const composer = page.getByLabel('message composer')
  // The machine can be very busy: wait for the thing itself, not for a while.
  const until = async (read, ms = 45_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await read().catch(() => false)) return true; await page.waitForTimeout(150) } return false }
  const is = (what, ok, saw) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${box}: ${what}${ok ? '' : ` (saw ${JSON.stringify(saw)})`}`) }
  const shot = (what) => page.screenshot({ path: `${shots}/onward-${box}-${what}.png` })
  const write = async (text, keys) => { await composer.click(); await page.keyboard.type(text); await page.keyboard.press(keys) }
  const said = () => page.locator('[data-message-role="user"]').last().innerText().catch(() => '')
  const quiet = async () => { await page.locator('[data-message-role="assistant"]').first().waitFor({ timeout: 90_000 }); await page.getByRole('button', { name: 'stop generating' }).waitFor({ state: 'detached' }).catch(() => {}); await page.waitForTimeout(1500) }
  const open = async (name) => { await page.locator('[data-conversation-id]').filter({ hasText: name }).first().click(); await quiet() }
  try {
    await page.goto(url, { timeout: 120_000 }); await composer.waitFor({ timeout: 90_000 })
    // Names of its own: both composers share one engine, and so one list.
    const names = box === 'classic' ? ['Apples one', 'Pears two', 'Plums three'] : ['Beets one', 'Leeks two', 'Kale three']; const [, second, third] = names
    const to = (text) => sends.find((s) => JSON.stringify(s.message).includes(text))?.session_id
    for (const name of names) {
      await page.getByRole('button', { name: 'New chat' }).first().click().catch(() => {})
      await page.waitForTimeout(400); await write(name, 'Enter'); await quiet()
    }
    const list = async () => (await page.locator('[data-conversation-id]').allInnerTexts()).map((t) => t.split('\n')[0])
    const before = await list(); console.log(`      ${box}: list ${JSON.stringify(before)}`)
    await open(third); const from = before.findIndex((t) => t.includes(third)); await shot('before')
    const below = before[from + 1] ?? ''; await write('and slice them', 'ControlOrMeta+Enter'); await until(async () => (await said()).startsWith(below.slice(0, 5)))
    is('the chat below is open', below && (await said()).startsWith(below.slice(0, 5)), [below, await said()])
    is('its message goes to the chat it was written in', await until(async () => to('and slice them') !== undefined) && to('and slice them') === to(third), sends.map((s) => [s.session_id, s.message]))
    is('the box is empty, with the caret in it', (await composer.innerText()).trim() === '' && await page.evaluate(() => document.activeElement?.closest('[contenteditable="true"]') !== null))
    await shot('after')
    const row = page.locator('[data-conversation-id]').last(), last = await row.getAttribute('data-conversation-id'); await row.click(); await quiet(); await write('the last one', 'ControlOrMeta+Enter'); await until(async () => (await page.locator('[data-message-role="user"]').count()) === 0)
    is('after the last one a new chat', (await page.locator('[data-message-role="user"]').count()) === 0, await said()); await shot('last')
    const count = sends.length; is('that one goes to its chat, too', await until(async () => to('the last one') !== undefined) && to('the last one') === last, sends.map((s) => [s.session_id, s.message])); await open(second); await write('hold on', 'Enter'); await write('and this', 'ControlOrMeta+Enter'); await page.waitForTimeout(4000)
    is('while it works it only sends, and stays', (await page.locator('[data-message-role="user"]').allInnerTexts()).join().includes('hold on') && sends.length >= count + 1, await said())
    await until(async () => sends.length >= 7, 15_000); is('each message went out once', new Set(sends.map((s) => JSON.stringify(s.message))).size === sends.length && sends.length === 7, sends.map((s) => s.message))
  } catch (e) { failed++; console.log(`FAIL  ${box}: ${e.message.split('\n').slice(0, 10).join('\n      ')}`); await shot('failed').catch(() => {}) }
  await context.close()
}
for (const box of ['classic', 'rich']) await run(box)
await browser.close(); process.exit(failed ? 1 : 0)
