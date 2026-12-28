// A question that arrives while somebody types, and the way out of the box with real keys. Made-up model, made-up words.
// node try.mjs PAGE SCRATCH SHOTS WEB BROWSER
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const [, , url, scratch, shots, web, which] = process.argv
const engines = createRequire(`${web}/package.json`)('@playwright/test')
const call = (fn, input = {}) => JSON.parse(execFileSync(scratch, ['call', fn, JSON.stringify(input)], { encoding: 'utf8', cwd: web, maxBuffer: 1 << 28 }))
const results = [], problems = []
const check = (name, ok, seen) => { results.push(!!ok); console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${ok ? '' : `   saw ${JSON.stringify(seen)?.slice(0, 600)}`}`) }
const browser = await engines[which].launch()
const page = await (await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'dark' })).newPage(); page.setDefaultTimeout(20_000)
page.on('pageerror', (e) => problems.push(e.message.slice(0, 300)))
const shot = async (name) => { await page.waitForTimeout(500); await page.locator('[data-chat-session-id]').first().screenshot({ path: join(shots, `${which}-${name}.png`) }).catch(() => {}) }
const part = async (name, run) => { try { await run() } catch (e) { await page.screenshot({ path: join(shots, `${which}-failed-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {}); check(name, false, e.message.split('\n').slice(0, 6).join(' ')) } }
const box = page.locator('[data-chat-session-id] footer [contenteditable="true"]').first()
const panel = page.locator('[data-question-panel]').first()
const at = () => page.evaluate(() => { const a = document.activeElement; if (!a || a === document.body) return 'the page'; if (a.closest('[data-question-panel]')) return `question: ${a.getAttribute('aria-label') ?? a.textContent.trim().slice(0, 40)}`; if (a.closest('footer') && a.isContentEditable) return 'the box'; return `${a.tagName} ${a.getAttribute('aria-label') ?? a.getAttribute('placeholder') ?? a.textContent.trim().slice(0, 40)}` })
const chat = () => page.locator('[data-chat-session-id]').first().getAttribute('data-chat-session-id')
const open = async () => call('harness::ask::list', { session_id: await chat() }).entries.filter((e) => e.state === 'open').length
/** A new chat whose agent asks; the person goes on typing meanwhile, and the question waits. */
const typing = async (asks = 'ask me') => {
  await page.getByRole('button', { name: /^new chat/i }).first().click(); await page.waitForTimeout(900)
  await box.click(); await page.keyboard.insertText(asks); await page.keyboard.press('Enter')
  await page.waitForTimeout(400); await box.click()
  for (const end = Date.now() + 9000; Date.now() < end; ) await page.keyboard.type('and one more thing ', { delay: 60 })
  return { waits: !(await panel.isVisible()), at: await at() }
}
const done = async () => { if (await panel.isVisible()) await page.getByRole('button', { name: 'Dismiss question' }).first().click(); await page.waitForTimeout(800) }

await page.goto(url, { timeout: 60_000 }); await box.waitFor({ timeout: 60_000 })
await page.getByText('Sonnet 5 6').first().waitFor({ state: 'attached', timeout: 60_000 }); await page.waitForTimeout(1500)

for (const keys of ['Tab', 'Shift+Tab']) await part(keys, async () => {
  const before = await typing(); check(`${keys}: the question waits while somebody types`, before.waits && before.at === 'the box', before)
  await page.keyboard.press(keys); await page.waitForTimeout(500)
  check(`${keys}: it shows then`, await panel.isVisible())
  const now = await at(); check(`${keys}: the focus is not left on the page`, now !== 'the page', now); console.log(`      after ${keys} the focus is on: ${now}`)
  if (keys === 'Tab') { check('Tab: the answer box has the caret', now === 'the box', now); await shot('question') }
  await page.keyboard.press('Enter'); await page.waitForTimeout(700)
  check(`${keys}: the question goes on waiting after it`, (await panel.isVisible()) && (await open()) === 1, [await panel.isVisible(), await open()])
  await done()
})
await part('the way back', async () => {
  await typing(); await page.keyboard.press('Tab'); await panel.waitFor(); await page.waitForTimeout(400)
  await page.keyboard.press('Shift+Tab'); const now = await at()
  check('Shift+Tab leads from the answer box to the answers', /question: .*Plum/.test(now), now)
  await page.keyboard.press('Tab'); check('and Tab back into the box', (await at()) === 'the box', await at()); await done()
})
await part('a locked box', async () => {
  const tree = { questions: [{ header: 'Tree', question: 'Which tree?', free_text: false, options: [{ label: 'Pear' }, { label: 'Plum' }] }] }
  await typing(`call harness::ask ${JSON.stringify(tree)}`); await page.keyboard.press('Tab'); await panel.waitFor()
  // At once: the first keys after it came.
  for (const key of ['Enter', 'Space', '1', '2', 'Enter']) await page.keyboard.press(key)
  await page.waitForTimeout(500)
  const locked = !(await box.isVisible()) || (await page.locator('.composer-shell [contenteditable="true"]').count()) === 0
  const where = await page.evaluate(() => document.activeElement?.classList.contains('composer-shell'))
  check('a question without words of one’s own: the composer has the focus', where, [locked, await at()])
  for (const key of ['Enter', 'Space', '1', 'Enter']) { await page.keyboard.press(key); await page.waitForTimeout(250) }
  const picked = await panel.locator('[aria-pressed="true"]').count()
  check('and it goes on waiting after Enter, space and a digit, with nothing picked', (await panel.isVisible()) && (await open()) === 1 && picked === 0, [await panel.isVisible(), await open(), picked])
  await page.keyboard.press('Shift+Tab'); check('Shift+Tab leads to its answers', /question: .*Plum/.test(await at()), await at()); await done()
})
await part('elsewhere', async () => {
  await typing(); const other = page.getByPlaceholder(/search traces/i).first(); await other.click(); await page.waitForTimeout(800)
  check('a click into another pane: the question shows, and the focus stays there', (await panel.isVisible()) && /INPUT/.test(await at()), [await panel.isVisible(), await at()])
  await done()
})
await part('the draft', async () => {
  await typing(); const words = (await box.innerText()).trim(); await page.keyboard.press('Tab'); await panel.waitFor(); await done(); await page.waitForTimeout(700)
  check('the unsent message comes back whole', (await box.innerText()).trim() === words && words.length > 40, [words.slice(0, 60), (await box.innerText()).slice(0, 60)])
})
if (which === 'chromium') await part('on a phone', async () => {
  await typing(); await page.keyboard.press('Tab'); await panel.waitFor(); await page.setViewportSize({ width: 390, height: 780 }); await shot('phone')
  const wide = await page.evaluate(() => document.documentElement.scrollWidth); check('nothing sticks out at 390 px', wide <= 390, wide)
})
check('no error on the page', problems.length === 0, problems)
await browser.close(); console.log(`${which}: ${results.filter(Boolean).length} of ${results.length}`); process.exit(results.every(Boolean) ? 0 : 1)
