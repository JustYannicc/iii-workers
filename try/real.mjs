// New chats in git worktrees, with the real harness and the real IDE worker: nothing here is made up but the model.
// The page's calls are only listened to. One scene after the other: the setting and the last folder are the engine's.
import { chromium } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
const { PAGE_URL: url, SHOTS: shots, REPOS: base, III: iii, III_ENGINE_URL: engine } = process.env
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd, stdio: 'pipe' }).toString()
const call = (fn, json) => execFileSync(iii, ['call', '--engine', engine, fn, '--json', JSON.stringify(json)], { stdio: 'pipe' }).toString()
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
function repo(name, slow) {
  const home = `${base}/${name}`; mkdirSync(`${home}/seed/web`, { recursive: true })
  git(`${home}/seed`, 'init', '-q', '-b', 'main'); writeFileSync(`${home}/seed/web/a.txt`, 'a\n'); git(`${home}/seed`, 'add', '.'); git(`${home}/seed`, 'commit', '-qm', 'first')
  git(home, 'clone', '-q', '--bare', 'seed', 'origin.git'); git(home, 'clone', '-q', 'origin.git', 'notes')
  // The remote is one commit ahead of what is here.
  writeFileSync(`${home}/seed/web/newer.txt`, 'b\n'); git(`${home}/seed`, 'add', '.'); git(`${home}/seed`, 'commit', '-qm', 'newer'); git(`${home}/seed`, 'push', '-q', '../origin.git', 'main')
  writeFileSync(`${home}/notes/.git/hooks/post-checkout`, `#!/bin/sh\nsleep ${slow}\n`, { mode: 0o755 }); return { home, path: `${home}/notes`, slow }
}
const trees = (r) => readdirSync(r.home).filter((n) => n.startsWith('notes.')).sort()
const hang = createServer(() => {}).listen(49504, '127.0.0.1')
const browser = await chromium.launch(); let failed = 0
async function scene(name, { hold = {}, slow = 4, box, on = true, remote = true, make = repo, size = 'desktop', folder = (r) => r.path }, act) {
  const phone = size === 'phone', id = name.replace(/\W+/g, '-'), r = make(id, slow)
  call('harness::chat-settings::set', { patch: { worktrees: { new_chats: on, from_remote: remote } } }); call('harness::folders::upsert', { path: folder(r) })
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 800 }, colorScheme: 'dark', deviceScaleFactor: 2, hasTouch: phone, isMobile: phone })
  if (box) await context.addInitScript((b) => localStorage.setItem('iii-composer', b), box)
  const is = (what, ok, saw) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${what}${ok ? '' : ` (saw ${JSON.stringify(saw)?.slice(0, 700)})`}`) }
  const note = (what) => console.log(`note  ${name}: ${what}`)
  const page = await context.newPage(); page.setDefaultTimeout(60_000); page.on('pageerror', (e) => is(`exception ${e.message.slice(0, 200)}`, false))
  await page.route(/:4747\//, (x) => x.abort()); await page.route(/agentation/, (x) => x.fulfill({ contentType: 'text/javascript', body: 'export const Agentation = () => null' }))
  const s = { r, page, is, note, creates: [], made: [], cancels: [], ensures: [], sends: [] }, asked = new Set()
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((raw) => { let m; try { m = JSON.parse(raw) } catch { return server.send(raw) }
      if (hold.cancel && m.function_id === 'shell::worktree::setup::cancel') setTimeout(() => server.send(raw), hold.cancel); else server.send(raw)
      if (m.type !== 'invokefunction') return
      if (m.function_id === 'shell::worktree::create') { s.creates.push(m.data); asked.add(m.invocation_id) }
      if (m.function_id === 'shell::worktree::setup::cancel') s.cancels.push(m.data)
      if (m.function_id === 'session::ensure') s.ensures.push(m.data)
      if (m.function_id === 'harness::send') s.sends.push(m.data) })
    server.onMessage((raw) => { let m; try { m = JSON.parse(raw) } catch { return ws.send(raw) }
      const answers = m.type === 'invocationresult' && asked.delete(m.invocation_id); if (answers) s.made.push(m.result ?? m.error)
      if (answers && hold.answer && s.made.length === 1) setTimeout(() => ws.send(raw), hold.answer); else ws.send(raw) })
  })
  Object.assign(s, { composer: page.getByLabel('message composer'), rows: page.locator('[data-message-role="user"]'), choice: page.locator('[data-new-chat-worktree] button') })
  s.until = async (read, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await read()) return true; await wait(100) } return false }
  s.settle = async () => { await s.composer.waitFor({ timeout: 120_000 }); await page.waitForTimeout(2500) }
  s.box = async () => (await s.composer.innerText()).trim()
  s.words = () => page.locator('.chat-surface').first().innerText()
  s.press = (what) => what[phone ? 'tap' : 'click']()
  s.go = async () => phone ? s.press(page.getByRole('button', { name: /^send/i }).first()) : page.keyboard.press('Enter')
  s.send = async (text) => { await s.composer.click(); await page.keyboard.type(text); await s.go() }
  s.stop = () => s.press(page.getByRole('button', { name: 'stop generating' }).first())
  s.shot = (what) => page.screenshot({ path: `${shots}/${id}-${what}.png` })
  s.where = () => JSON.stringify(s.sends.at(-1)?.options ?? s.sends.at(-1) ?? '')
  s.answered = () => s.until(async () => (await s.words()).includes('You wrote:'), 60_000)
  try { await page.goto(url, { timeout: 120_000 }); await s.settle(); await act(s) } catch (e) { is(e.message.split('\n').slice(0, 6).join(' / '), false); await s.shot('broke').catch(() => {}) }
  chmodSync(r.home, 0o755); await context.close()
}
/** It went out once, in a worktree that is really there, on a branch of its own. */
async function inTree(s, text) {
  await s.until(() => s.sends.length > 0); await s.answered(); const [tree] = trees(s.r), at = `${s.r.home}/${tree}`
  s.is('goes out once', s.sends.length === 1 && (await s.rows.count()) === 1, [s.sends.length, await s.rows.allInnerTexts()])
  s.is('one worktree is on the disk', trees(s.r).length === 1, trees(s.r)); if (!tree) return
  s.is('git knows it, on a branch of its own', git(s.r.path, 'worktree', 'list').includes(at) && /^chat-/.test(git(at, 'branch', '--show-current')), git(s.r.path, 'worktree', 'list'))
  s.is('the session and the message work there', JSON.stringify(s.ensures.at(-1)).includes(at) && s.where().includes(at), [s.ensures.at(-1), s.sends.at(-1)])
  s.is('the chat says so, and has the answer', (await s.words()).includes('its own worktree') && (await s.words()).includes('You wrote:'), await s.words())
  s.is("the person's own checkout is untouched", git(s.r.path, 'status', '--porcelain') === '' && git(s.r.path, 'branch', '--show-current').trim() === 'main', git(s.r.path, 'status'))
  return at
}
const plain = (name) => { const home = `${base}/${name}`; mkdirSync(`${home}/notes`, { recursive: true }); writeFileSync(`${home}/notes/a.txt`, 'a\n'); return { home, path: `${home}/notes` } }
const pick = async (s, what) => { await s.press(s.choice.first()); const one = s.page.getByRole('option', { name: what }).or(s.page.getByRole('radio', { name: what })).or(s.page.getByRole('menuitemradio', { name: what })).first(); await one.waitFor(); await s.shot('choice'); await s.press(s.page.getByText(what, { exact: true }).last()) }
for (const [size, box] of [['desktop', undefined], ['desktop', 'rich'], ['phone', 'rich']]) await scene(`made ${size} ${box ?? ''}`, { size, box }, async (s) => {
  await s.send('Tidy the notes'); await s.until(async () => /preparing worktree/i.test(await s.words())); await s.shot('waiting')
  s.is('the message shows while it waits', (await s.rows.count()) === 1 && s.sends.length === 0, [await s.rows.count(), s.sends.length])
  const at = await inTree(s); await s.shot('made'); if (!at) return
  s.is("it starts from the remote's newest commit", git(at, 'log', '--format=%s', '-1').trim() === 'newer', git(at, 'log', '--oneline'))
  await s.send('And once more'); await s.until(() => s.sends.length === 2); s.is('the next message stays there', s.where().includes(at) && trees(s.r).length === 1, s.sends.at(-1))
  await s.page.reload(); await s.settle(); await s.until(async () => (await s.rows.count()) === 2); await s.send('After a reload'); await s.until(() => s.sends.length === 3); s.is('also after a reload', s.where().includes(at) && trees(s.r).length === 1, s.sends.at(-1))
})
await scene('a subfolder', { folder: (r) => `${r.path}/web` }, async (s) => { await s.send('In web'); const at = await inTree(s); s.is('stays in the same subfolder', s.where().includes(`${at}/web`), s.sends.at(-1)) })
await scene('picked in the row', { on: false }, async (s) => {
  s.is('off as the setting says', /Current checkout/.test(await s.choice.first().innerText()), await s.choice.allInnerTexts()); await pick(s, 'New worktree')
  s.is('the row says it', await s.until(async () => /New worktree/.test(await s.choice.first().innerText()), 5000), await s.choice.allInnerTexts()); await s.send('Only this one'); await inTree(s); await s.shot('sent')
})
await scene('taken off in the row', {}, async (s) => { await pick(s, 'Current checkout'); await s.send('Right here'); await s.until(() => s.sends.length > 0); await s.answered(); s.is('no worktree, in the folder itself', s.creates.length === 0 && trees(s.r).length === 0 && s.where().includes(s.r.path), [s.creates, s.sends]) })
await scene('stopped halfway', { slow: 20 }, async (s) => {
  await s.send('Not after all'); await s.until(() => trees(s.r).length === 1); await s.page.waitForTimeout(500); await s.stop(); await s.until(async () => (await s.box()) === 'Not after all', 15_000); await s.shot('stopped')
  s.is('the message is back, nothing went out', (await s.box()) === 'Not after all' && s.sends.length === 0 && s.ensures.length === 0 && (await s.rows.count()) === 0, [await s.box(), s.sends.length, s.ensures.length])
  s.is('it says so', (await s.words()).includes('Stopped before this chat started'), await s.words())
  s.is('and the half-made worktree is gone, its branch too', await s.until(() => trees(s.r).length === 0 && !git(s.r.path, 'branch').includes('chat-'), 15_000), [trees(s.r), git(s.r.path, 'branch')]); s.is('cancelled once, by its own id', s.cancels.length === 1 && s.cancels[0].id === s.creates[0].setup && !('branch' in s.creates[0]), [s.cancels, s.creates])
  await s.composer.click(); await s.go(); await inTree(s); s.is('sent again, it gets another one', s.creates.length === 2 && s.creates[1].setup !== s.creates[0].setup, s.creates)
})
// The worktree is done in the very moment of the Stop: cut off or handed out, but never both and never neither.
for (const [n, at] of [2650, 2700, 2740, 2780, 2820, 2860].entries()) await scene(`done as it is stopped ${n + 1}`, { slow: 3 }, async (s) => {
  await s.send('Just in time'); await s.until(() => trees(s.r).length === 1); await wait(at); const early = s.sends.length === 0; if (early) await s.stop().catch(() => {}); await wait(2500)
  if (s.sends.length > 0) return void s.note(`had gone out already at ${at} ms: ${JSON.stringify(trees(s.r))}`) || s.is('then its worktree stays', trees(s.r).length === 1, trees(s.r))
  s.note(`at ${at} ms: ${s.cancels.length} cancelled, on the disk ${JSON.stringify(trees(s.r))}, ${JSON.stringify(s.made.at(-1)).slice(0, 90)}`); s.is('the message is back', (await s.box()) === 'Just in time', await s.box())
  const [there] = trees(s.r); if (there) writeFileSync(`${s.r.home}/${there}/work.txt`, 'an hour of work'); await s.composer.click(); await s.go(); await inTree(s)
  if (there) s.is('the finished one is taken, with all that is in it', trees(s.r)[0] === there && readdirSync(`${s.r.home}/${there}`).includes('work.txt'), trees(s.r))
})
// The same moment for certain. The worker is done, for real, and the page does not know yet when Stop is pressed:
// its answer is still on the way, or the cancel is and comes too late. The finished one has to stay, with all that is in it.
for (const [name, hold, box] of [['the answer was on its way', { answer: 2500 }], ['the answer was on its way, new box', { answer: 2500 }, 'rich'], ['the cancel came too late', { cancel: 4000 }]]) await scene(`finished before the Stop, ${name}`, { slow: 3, hold, box }, async (s) => {
  await s.send('Just in time'); await s.until(() => trees(s.r).length === 1); if (hold.answer) await s.until(() => s.made.length === 1); else await wait(1500)
  s.is('the page still waits for it', s.sends.length === 0 && s.ensures.length === 0, [s.sends.length, s.ensures.length]); await s.stop()
  s.is('the message is back', await s.until(async () => (await s.box()) === 'Just in time', 5000), await s.box()); await s.until(() => s.made.length === 1); const [there] = trees(s.r)
  s.is('the worker had made it', !s.made[0]?.code && !!there && s.made[0].path.endsWith(there), [s.made[0], trees(s.r)]); s.is('it was asked to take it back, too late', s.cancels.length === 1, s.cancels); if (!there) return
  writeFileSync(`${s.r.home}/${there}/work.txt`, 'an hour of work'); await wait(5000); s.is('nothing is taken away', readdirSync(`${s.r.home}/${there}`).includes('work.txt'), trees(s.r))
  await s.composer.click(); await s.go(); await inTree(s); s.is('the next send works in that very one, with all that is in it', s.creates.length === 1 && trees(s.r)[0] === there && readdirSync(`${s.r.home}/${there}`).includes('work.txt') && s.where().includes(there), [s.creates.length, trees(s.r), s.sends.at(-1)])
})
await scene('sent again right after the Stop', { slow: 12 }, async (s) => {
  await s.send('At once'); await s.until(() => trees(s.r).length === 1); await wait(400); const [first] = trees(s.r); await s.stop(); await s.until(async () => (await s.box()) === 'At once', 5000); await s.composer.click(); await s.go()
  const at = await inTree(s); s.is('in a new one, the first is gone', !!at && !at.endsWith(first) && s.creates.length === 2, [at, first]); if (!at) return
  writeFileSync(`${at}/work.txt`, 'an hour of work'); await wait(6000); s.is('and nothing takes that away', readdirSync(at).includes('work.txt'), readdirSync(s.r.home))
})
await scene('stopped and left', { slow: 6 }, async (s) => { await s.send('Forget it'); await s.until(() => trees(s.r).length === 1); await s.stop(); await s.until(async () => (await s.box()) === 'Forget it', 15_000); await wait(9000); s.is('nothing is left on the disk', trees(s.r).length === 0, trees(s.r)); s.is('no word of tracking that cannot be loaded', !(await s.page.locator('body').innerText()).includes('Tracking could not be loaded')); await s.shot('left') })
await scene('reload in the middle', { slow: 15 }, async (s) => {
  await s.send('Outlives a reload'); await s.until(() => trees(s.r).length === 1); await s.composer.click(); await s.page.keyboard.type('and this'); await s.page.waitForTimeout(800); await s.page.reload(); await s.settle(); await s.shot('reloaded')
  s.is('message and later words are in the box, nothing went out', /^Outlives a reload\s+and this$/.test(await s.box()) && s.sends.length === 0 && s.ensures.length === 0, [await s.box(), s.sends.length, s.ensures.length])
  await s.composer.click(); await s.go(); await s.until(() => s.sends.length > 0); await s.answered(); s.is('sent again, it goes out once, in a worktree', s.sends.length === 1 && s.where().includes('notes.chat-'), s.sends); s.note(`worktrees after it: ${JSON.stringify(trees(s.r))}`)
})
await scene('no git repository', { make: plain }, async (s) => { await s.send('Just a folder'); await s.until(() => s.sends.length > 0); await s.answered(); await s.shot('sent'); s.is('works in the folder, without a word', s.where().includes(s.r.path) && !/worktree/i.test(await s.words()), [s.sends.at(-1), await s.words()]) })
await scene('no git repository, picked', { make: plain, on: false }, async (s) => { await pick(s, 'New worktree'); await s.send('A worktree, please'); await s.until(() => s.sends.length > 0); await s.answered(); await s.shot('sent'); s.is('works in the folder, and says why', s.where().includes(s.r.path) && /without a worktree.*not in a git repository/s.test(await s.words()), await s.words()) })
for (const [name, to] of [['remote never answers', 'http://127.0.0.1:49504/notes.git'], ['remote is not there', 'http://127.0.0.1:9/notes.git']]) await scene(name, {}, async (s) => {
  git(s.r.path, 'remote', 'set-url', 'origin', to); const from = Date.now(); await s.send('Whatever is here'); await s.page.waitForTimeout(4000); if (s.sends.length === 0) await s.shot('waiting')
  await s.until(() => s.sends.length > 0, 120_000); s.note(`went out after ${Math.round((Date.now() - from) / 1000)} s`); const at = await inTree(s); await s.shot('sent'); if (!at) return
  s.is('from the commit that is here', git(at, 'log', '--format=%s', '-1').trim() === 'first', git(at, 'log', '--oneline')); s.is('and says so', /Fetching from origin failed, so this starts from origin\/main as it was last fetched/.test(await s.words()), await s.words())
})
await scene('it cannot be made', {}, async (s) => {
  chmodSync(s.r.home, 0o555); await s.send('Keep my words'); await s.until(async () => /could not start this chat/i.test(await s.words())); await s.shot('failed')
  s.is('sends nothing, says why, the words are back', s.sends.length === 0 && s.ensures.length === 0 && (await s.box()) === 'Keep my words' && /nothing was sent/.test(await s.words()), [await s.box(), await s.words()])
  await pick(s, 'Current checkout'); await s.composer.click(); await s.go(); await s.until(() => s.sends.length > 0); s.is('and goes without a worktree when asked to', s.where().includes(s.r.path) && trees(s.r).length === 0, s.sends.at(-1))
})
await browser.close(); hang.close(); console.log(failed ? `${failed} failed` : 'all good'); process.exit(failed ? 1 : 0)
