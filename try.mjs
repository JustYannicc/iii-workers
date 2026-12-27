// Both changes in a running console, made-up values only. node try.mjs PAGE SCRATCH STACK_DIR SHOTS WEB MCP_PORT BROWSER
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const [, , url, scratch, stack, shots, web, mcpPort, which] = process.argv
const engines = createRequire(`${web}/package.json`)('@playwright/test')
const call = (fn, input = {}) => JSON.parse(execFileSync(scratch, ['call', fn, JSON.stringify(input)], { encoding: 'utf8', cwd: web, maxBuffer: 1 << 28 }))
const results = [], problems = []
const check = (name, ok, seen) => { results.push(ok); console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${ok ? '' : `   saw ${JSON.stringify(seen)?.slice(0, 600)}`}`) }
const RANDOM = 'aB3dEF5gH7jK9mN1pQ2rS4tU6vW8xY0zAbCd'
const KEY = `npm_${RANDOM}`, OTHER = `ghp_${RANDOM}`
const chromium = which === 'chromium'
const browser = await engines[which].launch(chromium ? {} : { firefoxUserPrefs: { 'dom.events.asyncClipboard.readText': true, 'dom.events.testing.asyncClipboard': true } })
const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'dark' })
if (chromium) await context.grantPermissions(['clipboard-read', 'clipboard-write'])
const page = await context.newPage(); page.setDefaultTimeout(20_000)
page.on('pageerror', (e) => problems.push(e.message.slice(0, 300)))
const part = async (name, run) => { try { await run() } catch (e) { await page.screenshot({ path: join(shots, `${which}-failed-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {}); check(name, false, e.message.split('\n').slice(0, 6).join(' ')) } }
const shot = async (name) => {
  await page.waitForTimeout(700) // popovers and cards fade in
  await page.screenshot({ path: join(shots, `${which}-${name}.png`) })
  await page.locator('[data-chat-session-id]').first().screenshot({ path: join(shots, `${which}-${name}-chat.png`) }).catch(() => {})
}
const box = page.getByLabel('message composer').first()
const draft = () => box.evaluate((n) => n.innerText.replace(/\u200b|\ufeff/g, '').trim())
const strip = page.locator('[data-pasted-keys]')
const paste = async (text, keys = 'Control+V') => { await page.evaluate((t) => navigator.clipboard.writeText(t), text); await page.keyboard.press(keys) }
const send = async (text) => { await idle(); await box.click(); if (text) await page.keyboard.insertText(text); await page.getByRole('button', { name: 'send message' }).first().click() }
const until = async (what, test, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(250)) { const yes = page.getByRole('button', { name: 'approve', exact: true }).first(); if (await yes.isVisible().catch(() => false)) await yes.click().catch(() => {}); if (await test()) return } throw new Error(`${what}: not after ${ms} ms`) }
const idle = async () => { await until('the end of the turn', async () => !(await page.getByRole('button', { name: /stop generating|queue message/ }).first().isVisible())) }
const newChat = async () => { await page.getByRole('button', { name: /^new chat/i }).first().click(); await page.waitForTimeout(800) }
const held = async () => { const s = await page.evaluate(() => document.documentElement.outerHTML + JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href])); return [KEY, OTHER].filter((k) => s.includes(k)) }
/** Every file of the stack that holds the key: nobody was given it yet. */
const files = (dir, out = []) => { for (const f of readdirSync(dir)) { const p = join(dir, f), s = lstatSync(p); if (s.isDirectory()) files(p, out); else if (s.isFile() && s.size < 50e6 && readFileSync(p).includes(KEY)) out.push(p) } return out }
const card = page.locator('form.harness-ui-secret').last()
const ask = (field = 'NPM_TOKEN') => `call harness::ask::secret ${JSON.stringify({ label: 'npm token', reason: 'To publish the package.', command: { command: 'sh', args: ['-c', 'printf %s "$NPM_TOKEN" | sha256sum | cut -c1-64'], cwd: stack }, fields: [{ name: field, label: 'npm token' }] })}`

await page.goto(url, { timeout: 60_000 })
await box.waitFor({ timeout: 60_000 })
await page.getByText('Sonnet 5 6').first().waitFor({ state: 'attached', timeout: 60_000 })
await page.waitForTimeout(1500)

await part('a pasted key', async () => {
  await box.click(); await paste(`Publish the package.\n${KEY}`)
  await strip.waitFor()
  check('the key is a chip, the other line is in the draft', (await draft()) === 'Publish the package.' && (await strip.innerText()).includes('NPM_TOKEN'), [await draft(), await strip.innerText()])
  check('neither the page nor its storage holds the key', (await held()).length === 0, await held())
  await shot('chip')
  await page.keyboard.press('Enter'); await page.waitForTimeout(600)
  check('Enter sends nothing and says why', /then send/.test(await strip.innerText()) && (await draft()) === 'Publish the package.', await strip.innerText())
  await strip.getByRole('button', { name: 'NPM_TOKEN' }).click(); await page.getByLabel('Key name').waitFor(); await shot('chip-open'); await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Keep out of the chat' }).click()
  await page.waitForTimeout(400)
  check('one press leaves the name behind the words', /^Publish the package\.\s+NPM_TOKEN \(a secret kept/.test(await draft()) && !(await strip.isVisible()), await draft())
  await shot('kept'); await send('')
  await until('an answer', async () => /made-up model/.test(await page.locator('body').innerText()))
  check('no file of the stack holds the key', files(stack).length === 0, files(stack))
})
await part('the card', async () => {
  await send(ask()); await until('the card', () => card.isVisible())
  const field = card.getByLabel('npm token', { exact: true })
  await until('the key in the card', async () => (await field.inputValue()) === KEY, 8000)
  const said = await card.innerText()
  check('it shows the command and says where the value is from', /sha256sum/.test(said) && /what you kept out of this chat/.test(said), said)
  check('still nothing left the page', files(stack).length === 0, files(stack))
  await card.scrollIntoViewIfNeeded(); await shot('card-filled')
  await card.getByRole('button', { name: 'Save' }).click()
  await until('saved', async () => /saved for this command, once/.test(await page.locator('body').innerText()))
  const ref = await (async () => { let r; await until('the reference', async () => { r = /secret:\/\/once\.[0-9a-f]{32}/.exec(await page.locator('body').innerText())?.[0]; return !!r }); return r })()
  await send(`call shell::exec ${JSON.stringify({ command: 'sh', args: ['-c', 'printf %s "$NPM_TOKEN" | sha256sum | cut -c1-64'], cwd: stack, secret_env: { NPM_TOKEN: ref } })}`)
  const want = createHash('sha256').update(KEY).digest('hex')
  await until('the command', async () => (await page.locator('body').innerText()).includes(want))
  check('the command got exactly the pasted key', true)
  check('no file of the stack holds it afterwards', files(stack).length === 0, files(stack))
})
await part('kept while the card is open', async () => {
  await newChat(); await box.click(); await paste(OTHER); await strip.waitFor()
  await strip.getByRole('button', { name: 'GITHUB_TOKEN' }).click(); await page.getByLabel('Key name').fill('DEPLOY_KEY'); await page.keyboard.press('Enter')
  await strip.getByRole('button', { name: 'DEPLOY_KEY' }).waitFor(); await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Remove' }).waitFor({ state: 'hidden' }).catch(() => {})
  check('a chip can be renamed', true)
  await strip.getByRole('button', { name: 'DEPLOY_KEY' }).click(); await page.getByRole('button', { name: 'Remove' }).click()
  check('and removed', !(await strip.isVisible()))
  await send(ask()); await until('the card', () => card.isVisible())
  const field = card.getByLabel('npm token', { exact: true }); await field.waitFor()
  await box.click(); await paste(`${KEY}\nNPM_TOKEN_2=${OTHER}`); await strip.waitFor()
  check('two keys at once are two chips', /Keep all 2/.test(await strip.innerText()), await strip.innerText())
  await page.getByRole('button', { name: /Keep all 2/ }).click()
  await until('the key in the open card', async () => (await field.inputValue()) === KEY, 8000)
  check('a key kept while the card is open goes in', true)
  await card.getByRole('button', { name: 'Not now' }).click()
  await until('declined', async () => /declined/.test(await page.locator('body').innerText()))
})
await part('one key under two names', async () => {
  await newChat(); await box.click(); await paste(`OPENAI_API_KEY=${KEY}\nEMBEDDINGS_KEY=${KEY}`); await strip.waitFor()
  const said = await strip.innerText()
  check('both names are kept', /OPENAI_API_KEY/.test(said) && /EMBEDDINGS_KEY/.test(said) && /Keep all 2/.test(said), said)
  for (const name of ['OPENAI_API_KEY', 'EMBEDDINGS_KEY']) { await strip.getByRole('button', { name }).click(); await page.getByRole('button', { name: 'Remove' }).click() }
})
await part('paste as text', async () => {
  await newChat(); await box.click(); await paste(KEY, 'Control+Shift+V'); await page.waitForTimeout(500)
  check('Ctrl+Shift+V pastes the key as text', (await draft()) === KEY && !(await strip.isVisible()), await draft())
  await page.keyboard.press('Control+A'); await page.keyboard.press('Delete')
})
await part('add a secret on purpose', async () => {
  await newChat(); await box.click(); await page.keyboard.type('Log in with  and publish.', { delay: 10 }); for (let i = 0; i < 13; i++) await page.keyboard.press('ArrowLeft'); await page.keyboard.type('/secr', { delay: 30 }); await page.waitForTimeout(700); await shot('secret-menu')
  await page.keyboard.press('Enter'); const value = page.getByLabel('Value', { exact: true }); await value.waitFor()
  await value.fill('NPM_TOKEN=correct horse'); check('of a NAME=value it says that only the value is kept', await page.getByRole('button', { name: 'Keep all of it' }).isVisible())
  await value.fill('correct horse battery staple'); await page.getByLabel('Name', { exact: true }).fill('npm_token'); await shot('secret-dialog')
  check('the value is not in the page', !(await page.evaluate(() => document.documentElement.outerHTML)).includes('correct horse'))
  await page.getByRole('button', { name: 'Add to message' }).click(); await page.waitForTimeout(500)
  check('only its name is in the message', /^Log in with NPM_TOKEN \(a secret kept[^)]*\) and publish\.$/.test((await draft()).trim()), await draft())
  check('the caret is back in the message', await box.evaluate((n) => n.contains(document.activeElement)))
  await send(''); await until('an answer', async () => /made-up model/.test(await page.locator('body').innerText()))
  await send(ask()); await until('the card', () => card.isVisible())
  await until('the value in the card', async () => (await card.getByLabel('npm token', { exact: true }).inputValue()) === 'correct horse battery staple', 8000)
  check('the card has it filled in', true); await card.getByRole('button', { name: 'Not now' }).click()
})
if (chromium) {
  await part('on a phone', async () => {
    await page.setViewportSize({ width: 390, height: 780 }); await box.click(); await paste(KEY); await strip.waitFor(); await shot('chip-phone')
    const wide = await page.evaluate(() => document.documentElement.scrollWidth); check('nothing sticks out at 390 px', wide <= 390, wide)
    await page.setViewportSize({ width: 1180, height: 860 })
    await strip.getByRole('button', { name: 'NPM_TOKEN' }).click(); await page.getByRole('button', { name: 'Remove' }).click()
  })
}
check('no error on the page', problems.length === 0, problems)
await browser.close()
console.log(`${which}: ${results.filter(Boolean).length} of ${results.length}`)
process.exit(results.every(Boolean) ? 0 : 1)
