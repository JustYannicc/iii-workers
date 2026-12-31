// Pick a saved secret behind `$`, send, and approve it on the card, in one go in a running console. Made-up values and a made-up model only.
// node look.mjs PAGE SCRATCH SHOTS WEB PERSON
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const [, , url, scratch, shots, web, person] = process.argv
const { chromium } = createRequire(`${web}/package.json`)('@playwright/test')
const call = (fn, input = {}) => JSON.parse(execFileSync(scratch, ['call', fn, JSON.stringify(input)], { encoding: 'utf8', cwd: web, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }))
const results = [], problems = [], sent = []
const check = (name, ok, seen) => { results.push(!!ok); console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${ok ? '' : `   saw ${JSON.stringify(seen)?.slice(0, 900)}`}`) }
const NAME = 'ORCHARD_TOKEN', value = `madeup-${randomBytes(9).toString('hex')}`, kept = `madeup-${randomBytes(9).toString('hex')}`
mkdirSync(shots, { recursive: true }); mkdirSync('/tmp/orchard', { recursive: true })
writeFileSync('/tmp/orchard/publish.sh', `if [ -z "$${NAME}" ]; then echo "${NAME} is not set"; exit 2; fi\necho "published with \${#${NAME}} characters"\n`)
// The person saves two, as Settings does: with the token of this made-up person's own store.
try { call('secrets::set', { name: NAME, value }) } catch { /* the token's file is made by this refusal */ }
const token = readFileSync(join(person, '.config/iii/secrets/manager.token'), 'utf8').trim()
for (const [name, v] of [[NAME, value], ['SHOP_PASSWORD', `madeup-${randomBytes(9).toString('hex')}`]]) call('secrets::set', { name, value: v, consumers: ['github'], manager_token: token })

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 2100, height: 900 }, colorScheme: 'dark', deviceScaleFactor: 2 })
await context.addInitScript(() => localStorage.setItem('iii-composer', 'rich'))
const page = await context.newPage(); page.setDefaultTimeout(20_000)
page.on('pageerror', (e) => problems.push(e.message.slice(0, 300)))
page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => sent.push(String(payload))))
const shot = async (name, what = page) => { await page.waitForTimeout(600); await what.screenshot({ path: join(shots, `${name}.png`) }) }
const part = async (name, body) => { try { await body() } catch (e) { await page.screenshot({ path: join(shots, `failed-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {}); check(name, false, e.message.split('\n').slice(0, 10).join(' ')) } }
const box = page.locator('[data-composer="rich"] .composer-rich').first(), frame = page.locator('[data-composer="rich"]').first()
const menu = page.locator('[data-composer-menu]'), row = (name) => menu.getByRole('option').filter({ hasText: name }).first()
const card = page.locator('form.harness-ui-secret').last()
const approve = async (until) => { for (let i = 0; i < 160; i++) { if (await until.isVisible().catch(() => false)) return; for (const name of ['allow once', 'approve']) { const yes = page.getByRole('button', { name, exact: true }).first(); if (await yes.isEnabled({ timeout: 100 }).catch(() => false)) await yes.click({ timeout: 2000 }).catch(() => {}) } await page.waitForTimeout(250) } await until.waitFor({ timeout: 1000 }) }
const chat = () => page.locator('[data-chat-session-id]').first().getAttribute('data-chat-session-id')
const around = async (name, parts) => { // the menu and the box, without the rest of the page
  await page.waitForTimeout(600)
  const boxes = (await Promise.all(parts.map((p) => p.boundingBox()))).filter(Boolean)
  const x = Math.min(...boxes.map((b) => b.x)) - 12, y = Math.min(...boxes.map((b) => b.y)) - 12
  await page.screenshot({ path: join(shots, `${name}.png`), clip: { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) + 12 - x, height: Math.max(...boxes.map((b) => b.y + b.height)) + 12 - y } })
}
await part('the page', async () => {
  await page.goto(url, { timeout: 120_000 }); await box.waitFor({ timeout: 120_000 })
  await page.getByText(/Sonnet 5[. ]6/).first().waitFor({ state: 'attached', timeout: 60_000 }); await page.waitForTimeout(1500)
})

await part('the menu', async () => {
  await box.click(); await page.keyboard.type('Log in with $'); await row('Add a secret').click()
  await page.getByLabel('Value', { exact: true }).fill(kept); await page.getByLabel('Name', { exact: true }).fill('DB_PASSWORD')
  await page.getByRole('dialog').locator('button[type="submit"]').click(); await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace')
  await page.keyboard.type('Publish the package with $'); await row(NAME).waitFor()
  const text = await row(NAME).innerText()
  check('the saved one says "You approve it", and where it is', /You approve it · Encrypted in iii/.test(text), text)
  check('so does the other one', /You approve it/.test(await row('SHOP_PASSWORD').innerText()))
  check('the kept one is there, and "Add a secret"', (await row('DB_PASSWORD').isVisible()) && (await row('Add a secret').isVisible()))
  await around('menu', [menu, frame]); await shot('menu-page')
  await page.keyboard.type('orch'); await page.waitForTimeout(400); await page.keyboard.press('Enter')
  await menu.waitFor({ state: 'detached' })
  const draft = await box.innerText()
  check('Enter puts in a chip with the name, and sends nothing', draft.includes(NAME) && !draft.includes('a secret') && (await page.getByText('made-up model').count()) === 0, draft)
  await around('box', [frame])
})
await part('the card', async () => {
  await page.keyboard.press('Enter'); await approve(card)
  await card.getByRole('button', { name: `Use the saved ${NAME}` }).waitFor()
  check('the card offers the one that was picked', true); await shot('card-page'); await shot('card', card)
  check('nothing has gone out yet', call('secrets::once::handed-out').handed_out.length === 0)
  await card.getByRole('button', { name: `Use the saved ${NAME}` }).click()
  check('one press says what Save does, and hands out nothing', (await card.innerText()).includes(`This hands your saved ${NAME} to the command above, once.`) && call('secrets::once::handed-out').handed_out.length === 0, await card.innerText())
  await shot('card-chosen', card)
})
await part('the command', async () => {
  await card.getByRole('button', { name: 'Save' }).click()
  await approve(page.getByText(`published with ${value.length} characters`).first())
  check('the command got the saved value, nobody typed it', true)
  const went = call('secrets::once::handed-out').handed_out
  check('it went out once, to the shell', went.length === 1 && went[0].name === NAME && went[0].worker === 'ide', went)
  await shot('done')
})
await part('nowhere else', async () => {
  const everything = JSON.stringify(call('session::messages', { session_id: await chat(), limit: 200 }))
  check('the message has the name', everything.includes(`${NAME} (a secret`), everything.slice(0, 400))
  const held = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.documentElement.outerHTML]))
  check('no message, page, storage, and nothing the page sent holds the value', ![everything, held, sent.join('\n')].some((s) => s.includes(value)))
  check('the frames were really read', sent.length > 20, sent.length)
})
check('no error on the page', problems.length === 0, problems)
await browser.close(); console.log(`${results.filter(Boolean).length} of ${results.length}`); process.exit(results.every(Boolean) ? 0 : 1)
