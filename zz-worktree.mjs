// The worktree part in a real console. Only what iii's released workers don't have yet is made up: the setting and shell::worktree::create.
// Each scene has a browser context of its own, so it begins in a new chat, and one that fails hides no other.
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'
const url = process.env.PAGE_URL, shots = process.env.SHOTS, repo = process.env.REPO, tree = `${repo}.chat-1`
const browser = await chromium.launch(); let failed = 0
const USER = '[data-message-role="user"]'
async function scene(size, name, { on = true, mode = 'ok' }, act) {
  if (process.env.ONLY && !process.env.ONLY.split(',').includes(name)) return
  const phone = size === 'phone'
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1400, height: 860 }, colorScheme: 'dark', deviceScaleFactor: 2, hasTouch: phone, isMobile: phone })
  const page = await context.newPage(); page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(120_000)
  const is = (what, ok, saw) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${size}, ${name}: ${what}${ok ? '' : ` (saw ${JSON.stringify(saw)?.slice(0, 500)})`}`) }
  page.on('console', (m) => { if (m.type() === 'error') console.log(`note  ${`${size}, ${name}`}: ${m.text().slice(0, 200)}`) }); page.on('requestfailed', (r) => { if (!/:4747|agentation/.test(r.url())) console.log(`note  ${`${size}, ${name}`}: ${r.url().slice(0, 120)} ${r.failure()?.errorText}`) })
  page.on('pageerror', (e) => is(`exception ${e.message.slice(0, 200)}`, false))
  const trail = []; let t0 = 0
  const s = { trail, begin: () => { t0 = Date.now(); trail.length = 0 }, mark: (what) => { if (t0) trail.push([Date.now() - t0, what]) }, page, phone, is, on, mode, creates: [], ensures: [], sends: [], sets: [], release: () => {} }
  await page.route(/:4747\//, (r) => r.abort())
  await page.route(/agentation/, (r) => r.fulfill({ contentType: 'text/javascript', body: 'export const Agentation = () => null' }))
  const calls = new Map()
  const lists = new Set(), settings = new Set(), workers = new Set(); let gate = 'manual'
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer()
    const answer = (m, result) => ws.send(JSON.stringify({ type: 'invocationresult', invocation_id: m.invocation_id, function_id: m.function_id, ...result }))
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw) } catch { return server.send(raw) }
      if (m.type === 'invokefunction') {
        const f = m.function_id
        s.mark(`> ${f}`); if (t0) calls.set(m.invocation_id, f)
        if (f === 'engine::functions::list') lists.add(m.invocation_id)
        if (f === 'engine::workers::list') workers.add(m.invocation_id)
        if (/^approval::(get-settings|set-mode)$/.test(f)) { if (m.data?.mode) gate = m.data.mode; return answer(m, { result: { settings: { mode: gate, approved_always: [], always_allow: [], mode_set_at: 1 } } }) }
        if (f === 'harness::chat-settings::get') settings.add(m.invocation_id)
        if (f === 'harness::chat-settings::set' && m.data?.patch?.worktrees) { s.sets.push(m.data.patch.worktrees); if ('new_chats' in m.data.patch.worktrees) s.on = m.data.patch.worktrees.new_chats; m.data.patch = {}; settings.add(m.invocation_id); return server.send(JSON.stringify(m)) }
        if (f === 'shell::worktree::create') {
          s.creates.push(m.data)
          if (s.mode === 'fail') return answer(m, { error: { code: 'S216', message: 'the disk is full' } })
          mkdirSync(tree, { recursive: true })
          const go = () => answer(m, { result: { path: tree, folder: tree, branch: 'chat-1', base: 'origin/main', commit: 'c0ffee' } })
          if (s.mode === 'wait') return void (s.release = go)
          return go()
        }
        if (f === 'session::ensure') s.ensures.push(m.data)
        if (f === 'harness::send') s.sends.push(m.data)
      }
      server.send(raw)
    })
    server.onMessage((raw) => {
      let m; try { m = JSON.parse(raw) } catch { return ws.send(raw) }
      if (m.type === 'invocationresult' && calls.has(m.invocation_id)) { s.mark(`< ${calls.get(m.invocation_id)}`); calls.delete(m.invocation_id) }
      if (m.type === 'invocationresult' && m.result) {
        if (workers.delete(m.invocation_id) && Array.isArray(m.result.workers)) { m.result.workers.push({ ...m.result.workers[0], id: 'gate', name: 'approval-gate' }); return ws.send(JSON.stringify(m)) }
        if (lists.delete(m.invocation_id) && Array.isArray(m.result.functions)) { m.result.functions.push({ function_id: 'shell::worktree::create' }); return ws.send(JSON.stringify(m)) }
        if (settings.delete(m.invocation_id)) { (m.result.settings ?? m.result).worktrees = { new_chats: s.on, from_remote: true }; return ws.send(JSON.stringify(m)) }
      }
      ws.send(raw)
    })
  })
  s.composer = page.getByLabel('message composer'); s.rows = page.locator(USER)
  s.box = async () => (await s.composer.innerText()).trim()
  s.words = () => page.locator('.chat-surface').first().innerText()
  s.shot = (what) => page.screenshot({ path: `${shots}/tree-${size}-${what}.png` })
  s.until = async (read, ms = 12_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await read()) return true; await page.waitForTimeout(100) } return false }
  s.settle = async () => { await s.composer.waitFor({ timeout: 60_000 }); await page.waitForTimeout(3000) }
  s.send = async (text) => { await s.composer.click(); await page.keyboard.type(text); s.begin(); if (phone) await page.getByRole('button', { name: /^send/i }).first().tap(); else await page.keyboard.press('Enter') }
  try { await page.goto(url, { timeout: 120_000 }); await s.settle(); is('begins in a new chat', (await s.rows.count()) === 0, await s.rows.allInnerTexts()); await act(s) } catch (e) { is(e.message.split('\n').slice(0, 6).join(' / '), false); await s.shot(`broke-${name.replace(/\W+/g, '-')}`).catch(() => {}) }
  await context.close()
}
await Promise.all(['desktop', 'phone'].map(async (size) => {
  for (let i = 0; i < Number(process.env.TIMES ?? 1); i++) await scene(size, 'setting off', { on: false }, async (s) => {
    await s.send('Off as before'); s.mark('= Enter done'); await s.until(() => s.sends.length === 1, 60_000)
    const end = s.trail.findIndex(([, w]) => w === '> harness::send'); console.log(`time  ${size}: Enter to send ${s.trail[end]?.[0]} ms`); if (process.env.TRAIL) for (const [ms, w] of s.trail.slice(0, end + 1)) console.log(`      ${size} ${ms} ${w}`); await s.shot(`off-${i}`)
    s.is('sent as before, no worktree', s.creates.length === 0 && s.sends.length === 1, [s.creates, s.sends.length])
  })
  await scene(size, 'made', {}, async (s) => {
    await s.send('Tree please'); await s.until(() => s.sends.length === 1)
    s.is('one worktree is asked for, only folder and fetch', s.creates.length === 1 && Object.keys(s.creates[0]).filter((k) => !k.startsWith('_')).sort().join() === 'from_remote,path', s.creates)
    s.is('the session begins in it', JSON.stringify(s.ensures.at(-1) ?? '').includes(tree), s.ensures.at(-1))
    await s.until(async () => (await s.words()).includes('its own worktree'))
    s.is('the chat says where it works', (await s.words()).includes('on branch chat-1, from origin/main'), await s.words())
    s.is('its message stands there once', (await s.rows.count()) === 1, await s.rows.allInnerTexts()); await s.shot('made')
  })
  const pick = async (s, from, to) => {
    const row = s.page.locator('.composer-context-row'), choice = row.locator('[data-new-chat-worktree] button')
    await choice.waitFor(); s.is(`the row says "${from}"`, (await choice.innerText()).includes(from), await choice.innerText())
    await (s.phone ? choice.tap() : choice.click()); await s.page.waitForTimeout(500); await s.shot(`choice-${to.replace(' ', '-')}`)
    // On a phone each choice is a label, with a radio only a screen reader sees.
    const option = s.phone ? s.page.locator('label:has(input[type="radio"])').filter({ hasText: to }) : s.page.getByRole('option', { name: new RegExp(to) })
    await (s.phone ? option.tap() : option.click()); await s.until(async () => (await choice.innerText()).includes(to)); await s.page.waitForTimeout(500)
    s.is(`and "${to}" once picked`, (await choice.innerText()).includes(to), await choice.innerText())
    const branch = row.locator('[data-project-controls] button').first()
    s.is(`the branch menu is ${to === 'New worktree' ? 'out of sight' : 'there'}`, (await branch.isVisible().catch(() => false)) === (to !== 'New worktree'), await row.innerText()); await s.shot(`picked-${to.replace(' ', '-')}`)
  }
  await scene(size, 'picked in the row', { on: false, mode: 'wait' }, async (s) => {
    await pick(s, 'Current checkout', 'New worktree')
    await s.send('A tree for this one'); await s.until(() => s.creates.length === 1); await s.page.waitForTimeout(900); await s.shot('picked-waiting')
    s.is('one worktree is asked for', s.creates.length === 1, s.creates)
    s.is('while it is made neither row nor strip', (await s.page.locator('.composer-context-row:visible, .composer-tray:visible').count()) === 0, await s.words())
    s.release(); await s.until(() => s.sends.length === 1); s.is('then it goes out', s.sends.length === 1 && JSON.stringify(s.ensures.at(-1) ?? '').includes(tree), [s.sends.length, s.ensures.at(-1)])
  })
  await scene(size, 'taken off in the row', {}, async (s) => {
    await pick(s, 'New worktree', 'Current checkout')
    await s.send('Right here please'); await s.until(() => s.sends.length === 1, 60_000)
    s.is('no worktree, and it goes out', s.creates.length === 0 && s.sends.length === 1, [s.creates, s.sends.length])
  })
  await scene(size, 'failed', { mode: 'fail' }, async (s) => {
    await s.send('Keep my words'); await s.until(async () => (await s.words()).includes('disk is full'))
    s.is('says why, and sends nothing', (await s.words()).includes('nothing was sent') && s.sends.length === 0, await s.words())
    s.is('the words are back, the row is gone', (await s.box()).includes('Keep my words') && (await s.rows.count()) === 0, [await s.box(), await s.rows.count()]); await s.shot('failed')
    const again = s.page.locator('.composer-tray [data-new-chat-worktree]')
    s.is('the choice is there, to go without one', (await again.count()) === 1 && (await again.innerText()).includes('New worktree'), await s.words())
    s.is('and no branch of the folder', !(await s.page.locator('.composer-tray [data-project-controls] button').first().isVisible().catch(() => false)), await s.words()); await s.page.waitForTimeout(900); await s.shot('failed-later')
  })
  await scene(size, 'being made', { mode: 'wait' }, async (s) => {
    await s.send('Waits for its tree'); await s.until(() => s.creates.length === 1); await s.page.waitForTimeout(900); await s.shot('waiting')
    s.is('the message shows', (await s.rows.count()) === 1 && (await s.rows.first().innerText()).includes('Waits for its tree'), await s.rows.allInnerTexts())
    s.is('with a word for the wait', /preparing worktree/i.test(await s.words()), await s.words())
    s.is('and no empty page any more', !(await s.words()).includes('What would you like to build?') && (await s.page.locator('[data-welcome]').count()) === 0, await s.words())
    s.is('the box is empty meanwhile', !(await s.box()).includes('Waits'), await s.box())
    s.release(); await s.until(() => s.sends.length === 1); await s.until(async () => (await s.words()).includes('its own worktree'))
    s.is('then it goes out, and still stands there once', s.sends.length === 1 && (await s.rows.count()) === 1, [s.sends.length, await s.rows.allInnerTexts()])
  })
  await scene(size, 'stopped', { mode: 'wait' }, async (s) => {
    await s.send('Not after all'); await s.until(() => s.creates.length === 1); await s.page.waitForTimeout(400)
    const stop = s.page.getByRole('button', { name: 'stop generating' }).first(); s.phone ? await stop.tap() : await stop.click()
    await s.until(async () => (await s.box()).includes('Not after all'))
    s.is('Stop gives it back and takes the row away', (await s.box()).includes('Not after all') && (await s.rows.count()) === 0 && s.sends.length === 0, [await s.box(), await s.rows.count(), s.sends.length]); await s.shot('stopped')
    s.is('and says so', /back in the composer/i.test(await s.words()), await s.words())
    const again = s.page.locator('.composer-tray [data-new-chat-worktree]')
    s.is('the choice is there, to go without one', (await again.count()) === 1 && (await again.innerText()).includes('New worktree'), await s.words())
    s.is('and no branch of the folder', !(await s.page.locator('.composer-tray [data-project-controls] button').first().isVisible().catch(() => false)), await s.words()); await s.page.waitForTimeout(900); await s.shot('stopped-later')
  })
  await scene(size, 'reloaded', { mode: 'wait' }, async (s) => {
    await s.send('Outlives a reload'); await s.until(() => s.creates.length === 1); await s.page.waitForTimeout(400)
    await s.page.reload(); await s.settle()
    s.is('the message is back in the box, nothing went out', (await s.box()).includes('Outlives a reload') && s.sends.length === 0, [await s.box(), s.sends.length])
    s.is('and stands nowhere else', (await s.rows.count()) === 0, await s.rows.allInnerTexts()); await s.shot('reloaded')
  })
  if (size === 'desktop') await scene(size, 'setting', {}, async (s) => {
    await s.page.goto(`${url}#/configuration`); await s.page.waitForTimeout(2500)
    const row = s.page.getByRole('switch', { name: 'New chats in their own worktree' })
    if ((await row.count()) === 0) await s.page.getByText('General', { exact: true }).first().click().catch(() => {})
    await row.first().waitFor(); await row.first().scrollIntoViewIfNeeded(); await s.shot('setting')
    s.is('it is there and on', (await row.first().getAttribute('aria-checked')) === 'true', await row.first().getAttribute('aria-checked'))
    s.is('with "Start worktrees from the remote" below it', (await s.page.getByRole('switch', { name: 'Start worktrees from the remote' }).count()) === 1, 0)
    await row.first().click(); await s.until(() => s.sets.length === 1); s.is('turning it off is saved', s.sets[0]?.new_chats === false, s.sets)
  })
}))
await browser.close(); console.log(failed ? `${failed} failed` : 'all good'); process.exit(failed ? 1 : 0)
