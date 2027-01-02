// node clicks.mjs gitlab|jira OUT WORKERS: the pull requests and issues pages with the real worker, and what a click does.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
const [, , WHICH, OUT, WORKERS] = process.argv, E = 'ws://127.0.0.1:27630', U = 'http://127.0.0.1:27633/'
mkdirSync(OUT, { recursive: true })
const W = `${WORKERS}/workers/${WHICH}`, DAY = `${OUT}/day.log`, log = openSync(`${OUT}/worker.log`, 'w')
const env = { ...process.env, III_URL: E, III_ENGINE_WS_URL: E, DAY_LOG: DAY }
const start = (...args) => spawn(process.env.NODE26 ?? 'node', args, { cwd: W, env, stdio: ['pipe', log, log] })
const connect = start('--import', `${W}/live/no-vitest.mjs`, `live/${WHICH}-day.ts`), worker = start('src/index.ts')
process.on('exit', () => { connect.kill(); worker.kill() })
const call = (f, d = {}) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }))
const writes = () => (existsSync(DAY) ? readFileSync(DAY, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((one) => one.what === 'write')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
for (let i = 0; ; i++) { try { if (call(`${WHICH}::items::sources`).sources?.length) break } catch {} if (i > 60) throw new Error('the worker never came'); await wait(1000) }
const set = async (on) => /* off, small or all */ { const { value } = call('configuration::get', { id: WHICH }); call('configuration::set', { id: WHICH, value: { ...value, console_changes: on } }); await wait(2000) }

const browser = await chromium.launch(), page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'dark' })).newPage()
const errors = [], failed = []; let n = 0
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300))); page.setDefaultTimeout(20000)
await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort())
const pane = page.locator('[data-item-pane]').last(), dialog = page.getByRole('dialog').last()
const last = (k = 1) => JSON.stringify(writes().slice(-k).map(({ method, path, rest, body }) => [method, path ?? rest, body]))
const step = async (name, run) => {
  n += 1; const file = `${OUT}/${String(n).padStart(2, '0')}-${name.replace(/\W+/g, '-').slice(0, 50)}`, before = writes().length
  try { await run(before); console.log('OK    ', name); await page.screenshot({ path: `${file}.png` }) } catch (e) { failed.push(name); console.log('FAILED', name, String(e.message).slice(0, 900)); await page.screenshot({ path: `${file}-FAILED.png` }).catch(() => {}); await page.keyboard.press('Escape').catch(() => {}) }
}
const grew = (before, by = 1) => expect.poll(() => writes().length, { timeout: 30000 }).toBe(before + by)
const open = async (hash, text, body) => {
  await page.goto(U, { waitUntil: 'domcontentloaded' }); await page.goto(`${U}${hash}`, { waitUntil: 'domcontentloaded' })
  const row = page.locator('[data-item-id]').filter({ hasText: text }).first(), there = pane.getByText(body).first()
  await row.waitFor({ state: 'attached', timeout: 90000 }); await wait(1500)
  // An item that was open is open again, and the list is hidden behind it.
  if (!(await there.isVisible())) await row.click()
  await there.waitFor()
}
// The list is hidden behind an item that is open.
const closeItem = async () => { await wait(2500); const shut = pane.getByRole('button', { name: 'Close', exact: true }).last(); if (await shut.isVisible()) await shut.click() }
const menu = async (name) => { await pane.getByRole('button', { name: 'More' }).last().click(); await page.getByRole('menuitem', { name }).click() }
const title = async (to) => { await pane.getByRole('button', { name: 'Edit the title' }).click(); const box = pane.getByLabel('Title', { exact: true }); await box.fill(to); await page.keyboard.press('Enter') }
// By key: iii's annotation tool, in development only, lies over that corner.
const comment = async (words) => { if (WHICH === 'gitlab') await page.getByRole('button', { name: /^Comment or review/ }).press('Enter'); const box = page.getByPlaceholder('Leave a comment'); await box.fill(words); await box.press('ControlOrMeta+Enter') }
const why = async (button) => [await button.getAttribute('aria-disabled'), await button.getAttribute('aria-description')]

if (WHICH === 'gitlab') {
  const go = () => open('#/pull-requests', 'Fix the thing', 'Why this?')
  const main = pane.getByRole('button', { name: /^(Auto-merge|Squash and merge|Merge|Rebase and merge)/ }).first()
  await step('Off: the buttons are grey, with the reason', async (b) => { await go(); const t = await why(pane.getByRole('button', { name: 'Edit the title' })); console.log('title', t, 'merge', await why(main)); expect(t[0]).toBe('true'); expect(t[1]).toMatch(/approval/); await grew(b, 0) })
  await set('small')
  await step('Small: a comment goes out and is listed, a merge stays grey', async (b) => {
    await go(); const t = await why(main); console.log('merge', t); expect(t[0]).toBe('true'); expect(t[1]).toMatch(/approval/); expect((await why(pane.getByRole('button', { name: 'Edit the title' })))[0]).toBe('true')
    await comment('A small word.'); await grew(b); await pane.getByText('A small word.').first().waitFor()
    await page.goto(U, { waitUntil: 'domcontentloaded' }); await page.goto(`${U}#/pull-requests`, { waitUntil: 'domcontentloaded' })
    await closeItem(); const line = page.getByRole('region', { name: 'Changed from here' }).last(); await expect(line).toContainText('You changed: Comment · !12 in ada/engine', { timeout: 60000 }); await page.screenshot({ path: `${OUT}/you-changed.png` }) })
  await step('Small: a command and a bot need an approval, and send nothing', async (b) => { await go(); await comment('Fine.\n /lgtm'); await page.getByText(/begins as a command does/).first().waitFor(); await page.screenshot({ path: `${OUT}/command.png` }); await grew(b, 0) })
  await set('all')
  await step('On: the title is saved', async (b) => { await go(); await title('Fix the thing well'); await grew(b); await pane.getByRole('heading', { name: 'Fix the thing well' }).waitFor() })
  await step('A comment goes out once', async (b) => { await comment('Tried by hand, it holds.'); await grew(b); await pane.getByText('Tried by hand, it holds.').first().waitFor(); await wait(2000); await grew(b, 1) })
  await step('Closing asks first, and a no closes nothing', async (b) => { await menu(/^Close/); console.log('asks:', (await dialog.innerText()).replace(/\s+/g, ' ').slice(0, 500)); await page.screenshot({ path: `${OUT}/asks-close.png` }); await dialog.getByRole('button', { name: 'Cancel' }).click(); await wait(1500); await grew(b, 0) })
  await step('With a yes it is closed', async (b) => { await menu(/^Close/); await wait(900); await dialog.locator('button[type=submit]').click(); await grew(b); await pane.getByText('Closed').first().waitFor() })
  await step('It is opened again', async (b) => { await menu(/^Reopen/); console.log('asks:', (await dialog.innerText()).replace(/\s+/g, ' ').slice(0, 500)); await wait(900); await dialog.locator('button[type=submit]').click(); await grew(b) })
  await step('It is merged with the second click', async (b) => { await expect.poll(() => main.getAttribute('aria-disabled'), { timeout: 30000 }).toBeNull(); console.log('merge:', await main.getAttribute('aria-description')); await main.click(); await wait(900); await grew(b, 0); await page.screenshot({ path: `${OUT}/asks-merge.png` }); await pane.getByRole('button', { name: / into .*\?$/ }).click(); await grew(b); expect(writes().at(-1).path).toMatch(/\/merge$/) })
} else {
  const go = () => open('#/issues', /Order new paper|Order the paper/, /Two boxes|Three boxes/)
  await step('Off: the buttons are grey, with the reason', async (b) => { await go(); const t = await why(pane.getByRole('button', { name: 'Edit the title' })); console.log('title', t); expect(t[0]).toBe('true'); expect(t[1]).toMatch(/approval/); await grew(b, 0) })
  await set('small')
  await step('Small: a comment goes out and is listed, a move stays grey', async (b) => {
    await go(); await comment('A small word.'); await grew(b); await pane.getByText('A small word.').first().waitFor()
    expect((await why(pane.getByRole('button', { name: 'Edit the title' })))[0]).toBe('true')
    await page.goto(U, { waitUntil: 'domcontentloaded' }); await page.goto(`${U}#/issues`, { waitUntil: 'domcontentloaded' })
    await closeItem(); const line = page.getByRole('region', { name: 'Changed from here' }).last(); await expect(line).toContainText('You changed: Comment · SHOP-2 in SHOP', { timeout: 60000 }); await page.screenshot({ path: `${OUT}/you-changed.png` }) })
  await set('all')
  await step('On: the title is saved, and the text stays', async (b) => { await go(); await title('Order the paper'); await grew(b); expect(writes().at(-1).body.fields).toEqual({ summary: 'Order the paper' }); await pane.getByRole('heading', { name: 'Order the paper' }).waitFor(); await pane.getByText('Two boxes.').waitFor() })
  await step('The description is changed in plain words', async (b) => { await pane.getByRole('button', { name: 'Edit the description' }).click(); const box = pane.getByRole('textbox', { name: 'Description', exact: true }); await expect(box).toHaveValue('Two boxes.'); await box.fill('Three boxes.'); await pane.getByRole('button', { name: 'Save', exact: true }).click(); await grew(b); await pane.getByText('Three boxes.').first().waitFor(); await expect(box).toHaveCount(0) })
  await step('A comment goes out once', async (b) => { await comment('The blue one, please.'); await grew(b); await pane.getByText('The blue one, please.').first().waitFor(); await wait(2000); await grew(b, 1) })
  await step('Somebody else gets it', async (b) => { await pane.getByRole('button', { name: 'Change assignees' }).click(); await page.locator('[data-choice]').filter({ hasText: 'Bob' }).click(); await page.screenshot({ path: `${OUT}/assignee.png` }); await page.keyboard.press('Escape'); await grew(b); expect(writes().at(-1).body.fields).toEqual({ assignee: { accountId: 'bob' } }); await pane.getByText('Bob Example').first().waitFor() })
  await step('Nobody has it', async (b) => { await pane.getByRole('button', { name: 'Change assignees' }).click(); await page.locator('[data-choice]').filter({ hasText: 'Bob' }).click(); await page.keyboard.press('Escape'); await grew(b); expect(writes().at(-1).body.fields).toEqual({ assignee: null }) })
  await step('It asks where to move it, and a no moves nothing', async (b) => { await menu(/^Move to/); await expect(dialog.getByRole('button', { name: 'Move to' })).toBeDisabled(); await dialog.getByRole('combobox').first().click(); await page.getByRole('option', { name: /Finish/ }).click(); await expect(dialog.getByRole('button', { name: 'Move to' })).toBeDisabled(); await page.screenshot({ path: `${OUT}/asks-move.png` }); await dialog.getByRole('button', { name: 'Cancel' }).click(); await wait(1500); await grew(b, 0) })
  await step('It is moved, with what Jira asks for', async (b) => { await menu(/^Move to/); await dialog.getByRole('combobox').first().click(); await page.getByRole('option', { name: /Finish/ }).click(); await dialog.getByRole('combobox').nth(1).click(); await page.getByRole('option', { name: 'Done', exact: true }).click(); await dialog.getByRole('button', { name: 'Move to' }).click(); await grew(b); const { rest, body } = writes().at(-1); expect(rest).toMatch(/\/transitions$/); expect(body.transition.id).toBe('21'); expect(body.fields).toEqual({ resolution: { name: 'Done' } }); await expect(dialog).toHaveCount(0) })
}
await step('Off again: the page shows it as before', async () => { await set('off'); await page.reload(); await wait(3000) })
console.log('writes', last(40)); console.log('no answer for', (existsSync(DAY) ? readFileSync(DAY, 'utf8') : '').split('\n').filter((l) => l.includes('"no answer"') || l.includes('unknown question')).slice(0, 8).join('\n').slice(0, 1500))
console.log('page errors', errors, 'failed', failed); if (failed.length || errors.length) console.log(readFileSync(`${OUT}/worker.log`, 'utf8').slice(-2500))
await browser.close(); process.exit(failed.length || errors.length ? 1 : 0)
