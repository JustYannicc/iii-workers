// The setup card in a real console, with the real IDE worker and real repositories. Only the harness's setting is made up,
// and the folder of a new chat (its repository here). Each scene has its own page and its own repository.
import { chromium } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
const url = process.env.PAGE_URL, shots = process.env.SHOTS, base = process.env.REPOS
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd, stdio: 'pipe' }).toString()
function repo(name, slow) {
  const home = `${base}/${name}`; mkdirSync(`${home}/seed/web`, { recursive: true })
  git(`${home}/seed`, 'init', '-q', '-b', 'main'); writeFileSync(`${home}/seed/web/a.txt`, 'a\n'); git(`${home}/seed`, 'add', '.'); git(`${home}/seed`, 'commit', '-qm', 'first')
  git(home, 'clone', '-q', '--bare', 'seed', 'origin.git'); git(home, 'clone', '-q', 'origin.git', 'notes')
  writeFileSync(`${home}/notes/.git/hooks/post-checkout`, `#!/bin/sh\nsleep ${slow}\n`, { mode: 0o755 }); return { home, path: `${home}/notes` }
}
const trees = (r) => readdirSync(r.home).filter((n) => n.startsWith('notes.'))
const browser = await chromium.launch(); let failed = 0
async function scene(name, { slow = 12, size = 'desktop', scheme = 'dark', readonly = false }, act) {
  if (process.env.ONLY && !process.env.ONLY.split(',').includes(name)) return
  const phone = size === 'phone', r = repo(name.replace(/\W+/g, '-'), slow); if (readonly) chmodSync(r.home, 0o555)
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 800 }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: phone, isMobile: phone })
  const is = (what, ok, saw) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${what}${ok ? '' : ` (saw ${JSON.stringify(saw)?.slice(0, 400)})`}`) }
  const s = { r, context, is, creates: [], sends: [], ensures: [] }
  s.open = async () => {
    const page = await context.newPage(); page.setDefaultTimeout(90_000); page.on('pageerror', (e) => is(`exception ${e.message.slice(0, 200)}`, false))
    await page.route(/:4747\//, (x) => x.abort()); await page.route(/agentation/, (x) => x.fulfill({ contentType: 'text/javascript', body: 'export const Agentation = () => null' }))
    const settings = new Set()
    await page.routeWebSocket(/.*/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((raw) => {
        let m; try { m = JSON.parse(raw) } catch { return server.send(raw) }
        if (m.type === 'invokefunction') {
          if (m.function_id === 'harness::chat-settings::get') settings.add(m.invocation_id)
          if (m.function_id === 'shell::worktree::create') { m.data.path = `${r.path}/web`; s.creates.push(m.data); return server.send(JSON.stringify(m)) }
          if (m.function_id === 'session::ensure') s.ensures.push(m.data)
          if (m.function_id === 'harness::send') s.sends.push(m.data)
        }
        server.send(raw)
      })
      server.onMessage((raw) => {
        let m; try { m = JSON.parse(raw) } catch { return ws.send(raw) }
        if (m.type === 'invocationresult' && m.result && settings.delete(m.invocation_id)) { (m.result.settings ?? m.result).worktrees = { new_chats: true, from_remote: true }; return ws.send(JSON.stringify(m)) }
        ws.send(raw)
      })
    })
    return page
  }
  s.on = (page) => Object.assign(s, { page, composer: page.getByLabel('message composer'), rows: page.locator('[data-message-role="user"]'), card: page.locator('[data-setup-phase]') })
  s.until = async (read, ms = 90_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await read()) return true; await new Promise((x) => setTimeout(x, 100)) } return false }
  s.settle = async () => { await s.composer.waitFor({ timeout: 120_000 }); await s.page.waitForTimeout(2500) }
  s.box = async () => (await s.composer.innerText()).trim()
  s.send = async (text) => { await s.composer.click(); await s.page.keyboard.type(text); phone ? await s.page.getByRole('button', { name: /^send/i }).first().tap() : await s.page.keyboard.press('Enter') }
  s.shot = (what) => s.page.screenshot({ path: `${shots}/${what}.png` })
  s.press = (label) => s.card.getByRole('button', { name: label })[phone ? 'tap' : 'click']()
  try { s.on(await s.open()); await s.page.goto(url, { timeout: 120_000 }); await s.settle(); await act(s) } catch (e) { is(e.message.split('\n').slice(0, 6).join(' / '), false); await s.shot(`broke-${name.replace(/\W+/g, '-')}`).catch(() => {}) }
  if (readonly) chmodSync(r.home, 0o755); await context.close()
}
const running = async (s) => { await s.card.waitFor(); await s.until(async () => (await s.card.locator('[data-setup-step="checkout"][data-setup-status="running"]').count()) === 1) }
const sent = async (s, inTree) => {
  await s.until(() => s.sends.length > 0); await s.page.waitForTimeout(1500)
  s.is('the message goes out once', s.sends.length === 1, s.sends.length)
  s.is(inTree ? 'in its worktree' : 'in the folder itself', JSON.stringify(s.ensures.at(-1) ?? '').includes('notes.chat-') === inTree, s.ensures.at(-1))
}
const scenes = [
  ['made', {}, async (s) => { await s.send('Tidy the notes'); await running(s); await s.shot('running'); s.is('the message stands above the card', (await s.rows.count()) === 1, await s.rows.count())
    await sent(s, true); s.is('the subfolder is kept', JSON.stringify(s.ensures.at(-1)).includes('/web'), s.ensures.at(-1)); await s.until(async () => (await s.card.count()) === 0); s.is('the card is gone then', (await s.card.count()) === 0); s.is('one worktree', trees(s.r).length === 1, trees(s.r)); await s.shot('sent') }],
  ['light', { scheme: 'light' }, async (s) => { await s.send('Tidy the notes'); await running(s); await s.shot('running-light'); await sent(s, true) }],
  ['phone', { size: 'phone' }, async (s) => { await s.send('Tidy the notes'); await running(s); await s.shot('running-phone'); await sent(s, true) }],
  ['cancel', { slow: 60 }, async (s) => { await s.send('Not after all'); await running(s); await s.press('Cancel'); await s.until(async () => (await s.box()).includes('Not after all'))
    s.is('the message is back, nothing went out', (await s.box()) === 'Not after all' && s.sends.length === 0 && (await s.rows.count()) === 0, [await s.box(), s.sends.length]); s.is('nothing is left on the disk', await s.until(() => trees(s.r).length === 0) && !git(s.r.path, 'branch').includes('chat-'), trees(s.r)); await s.shot('cancelled') }],
  ['locally', { slow: 60 }, async (s) => { await s.send('Right here'); await running(s); await s.press('Work locally'); await sent(s, false); s.is('no worktree is left', await s.until(() => trees(s.r).length === 0), trees(s.r)) }],
  ['failed', { readonly: true }, async (s) => { await s.send('Whatever it takes'); await s.until(async () => (await s.card.getAttribute('data-setup-phase').catch(() => '')) === 'failed'); await s.shot('failed'); s.is('it says why and keeps the message', (await s.rows.count()) === 1 && s.sends.length === 0 && /denied|failed|could not/i.test(await s.card.innerText()), await s.card.innerText())
    chmodSync(s.r.home, 0o755); await s.press('Try again'); await sent(s, true) }],
  ['reload', { slow: 45 }, async (s) => { await s.send('Outlives a reload'); await running(s); await s.composer.click(); await s.page.keyboard.type('and hur'); await s.page.waitForTimeout(800); await s.page.reload(); await s.composer.waitFor(); await s.card.waitFor({ timeout: 90_000 }); await s.shot('reloaded')
    await sent(s, true); s.is('only the message, the rest is in the box', !JSON.stringify(s.sends[0]).includes('hur') && (await s.box()) === 'and hur', [s.sends[0], await s.box()]); s.is('with the same worktree', trees(s.r).length === 1 && s.creates.length === 1, [trees(s.r), s.creates.length]) }],
  ['copy of the tab', { slow: 40 }, async (s) => { await s.send('Only once'); await running(s); const kept = await s.page.evaluate(() => JSON.stringify({ ...sessionStorage })); const first = s.page, copy = await s.open()
    await copy.addInitScript((all) => { if (!sessionStorage.length) for (const [k, v] of Object.entries(JSON.parse(all))) sessionStorage.setItem(k, v) }, kept); await copy.goto(url); await copy.waitForTimeout(7000); await s.until(() => s.sends.length > 0); await copy.reload(); await copy.waitForTimeout(5000); s.page = first; await sent(s, true) }],
]
// Three at a time: enough to be quick, few enough to keep the clock honest.
const line = [...scenes]; await Promise.all((process.env.AT_ONCE ? [1, 2] : [1]).map(async () => { for (let one = line.shift(); one; one = line.shift()) await scene(...one) }))
await browser.close(); console.log(failed ? `${failed} failed` : 'all good'); process.exit(failed ? 1 : 0)
