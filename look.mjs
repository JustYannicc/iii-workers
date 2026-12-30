// How high the message box is, with a suggestion and typed over it, in a running console with made-up chats.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/', OUT = process.argv[2]
const WORDS = 'Now run all the tests again on a phone and then commit the change.'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const browser = await chromium.launch(), before = process.env.WHAT === 'before'
let failed = 0
for (const choice of ['rich', 'classic']) for (const late of before ? [false] : [false, true]) {
  const name = `${choice}${late ? ', a late suggestion' : ''}`, title = `Pears ${choice} ${late ? 'late' : 'soon'}`
  const is = (what, ok, saw) => { if (!ok) failed++; console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}: ${what} (${saw})`) }
  const { session_id } = call('session::create', { title, kind: 'user', metadata: { surface: 'console', title_manual: true } })
  call('session::append', { session_id, message: { role: 'user', timestamp: Date.now() - 9000, content: [{ type: 'text', text: 'Fix the button, please.' }] } })
  call('session::append', { session_id, message: { role: 'assistant', timestamp: Date.now() - 5000, content: [{ type: 'text', text: 'Fixed, with a test.' }], stop_reason: 'end', model: 'made-up', provider: 'openai', error_message: null, usage: null } })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', deviceScaleFactor: 2, hasTouch: true, isMobile: true })
  await context.addInitScript((c) => localStorage.setItem('iii-composer', c), choice)
  const page = await context.newPage(); page.setDefaultTimeout(20000)
  // The released harness has no harness::next-prompt yet: these two answers are made up, the rest is real.
  let give = () => {}
  const typed = new Promise((done) => { give = done })
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer(), settings = new Set()
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw) } catch { return server.send(raw) }
      if (m.type === 'invokefunction' && m.function_id === 'harness::next-prompt') {
        const answer = () => ws.send(JSON.stringify({ type: 'invocationresult', invocation_id: m.invocation_id, function_id: m.function_id, result: { entry_id: 'e', suggestion: WORDS } }))
        return late ? void typed.then(answer) : void setTimeout(answer, 300)
      }
      if (m.type === 'invokefunction' && m.function_id === 'harness::chat-settings::get') settings.add(m.invocation_id)
      server.send(raw)
    })
    server.onMessage((raw) => {
      let m; try { m = JSON.parse(raw) } catch { return ws.send(raw) }
      if (m.type === 'invocationresult' && settings.delete(m.invocation_id) && m.result) { m.result.next_prompt = { enabled: true }; return ws.send(JSON.stringify(m)) }
      ws.send(raw)
    })
  })
  const composer = page.getByLabel('message composer'), hint = page.locator('[data-next-prompt]'), card = page.locator('.composer-card').first()
  const height = async () => { await page.waitForTimeout(700); return Math.round((await card.boundingBox()).height) }
  const shot = (what) => page.screenshot({ path: `${OUT}/${choice}-${late ? 'late-' : ''}${what}.png` })
  try {
    await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' })
    await composer.waitFor({ timeout: 120000 })
    const row = page.getByRole('button', { name: `open ${title}`, exact: true })
    if (!(await row.isVisible())) await page.getByRole('button', { name: 'show chats' }).first().tap()
    await row.getByText(title, { exact: true }).tap()
    await page.locator(`[data-chat-session-id="${session_id}"][data-chat-session-hydrated="true"]`).waitFor()
    if (late) {
      await page.waitForTimeout(1500)
      await composer.tap(); await page.keyboard.type('O')
      const before = await height(); give(); await page.waitForTimeout(1500)
      is('the box does not grow when it comes while something is written', (await height()) === before && (await hint.count()) === 0, `${before} px, then ${await height()} px`)
      await page.keyboard.press('Backspace'); await hint.waitFor()
      is('it has its two lines once the box is empty', (await height()) > before, `${await height()} px`)
    } else {
      await hint.waitFor()
      const shown = await height(); await shot('1-shown')
      await composer.tap(); await page.keyboard.type('O')
      const over = await height(); await shot('2-typed-over')
      if (before) {
        await page.keyboard.type('k')
        const two = await height()
        is('BEFORE the change it shrinks while somebody types', Math.min(over, two) < shown, `${shown} px, one letter ${over} px, two letters ${two} px`)
        await context.close(); continue
      }
      is('typed over, the box keeps its height', over === shown && (await hint.count()) === 0, `${shown} px, then ${over} px`)
      // The counter-check: without the mark it is as it was before the change.
      await card.evaluate((el) => el.removeAttribute('data-suggestion-room'))
      const without = await height()
      is('without the mark it shrinks to one line', without < shown, `${without} px`)
      await card.evaluate((el) => el.setAttribute('data-suggestion-room', 'true'))
      await page.keyboard.press('Backspace'); await hint.waitFor()
      const again = await height()
      await page.keyboard.press('Escape'); await hint.waitFor({ state: 'detached' })
      is('put away with Escape, the box is back at one line', again === shown && (await height()) === without, `${again} px, then ${await height()} px`)
    }
  } catch (e) { failed++; console.log(`FAILED ${name}: ${e.message.split('\n').slice(0, 6).join('\n   ')}`); await shot('failed').catch(() => {}) }
  await context.close()
}
await browser.close(); process.exit(failed ? 1 : 0)
