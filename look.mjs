import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const [url, web, tree, folder] = process.argv.slice(2), shots = `${folder}/shots`
const { registerWorker } = await import(join(process.env.SDK, 'dist/index.mjs')).catch(() => import(join(process.env.SDK, 'index.mjs')))
const { chromium } = createRequire(process.env.PW + '/package.json')('@playwright/test')
mkdirSync(shots, { recursive: true }); let failed = 0
const is = (what, ok, saw = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${ok ? '' : ` (saw ${JSON.stringify(saw)?.slice(0, 400)})`}`) }
const browser = await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] })
const drawn = await browser.newPage({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: 2 })
await drawn.setContent('<body style="margin:0;font:16px -apple-system;background:#fff"><div style="background:#ececec;padding:12px 16px;border-bottom:1px solid #ccc;text-align:center;font-weight:600">Shopping list</div><div style="padding:30px;font-size:22px;line-height:1.7"><b style="font-size:32px">Shopping list</b><br>Bread<br>Butter<br>Tomatoes<br>Basil</div></body>')
const picture = await drawn.screenshot({ type: 'png' }); await drawn.close()

// The worker, as far as a page sees it: the picture in parts, and the page used last gets it.
const iii = registerWorker(url, { workerName: 'computer' }), kept = new Map(), calls = []
const fn = (id, run) => iii.registerFunction(`computer::${id}`, async (input) => { calls.push({ ...input, id, shot: input?.id }); return run(input ?? {}) })
fn('sessions::list', () => ({ sessions: [], now_ms: Date.now() })); fn('displays', () => ({ os: 'macos', displays: [] }))
fn('snapshots::waiting', () => ({ ids: [...kept].filter(([, k]) => !k.taken).map(([id]) => id) }))
fn('snapshots::claim', async ({ id, used_ms_ago = 1e15 }) => {
  const k = kept.get(id); if (!k || k.taken) return { snapshot: null }
  k.offers.push(used_ms_ago); await new Promise((r) => setTimeout(r, 400))
  if (k.taken || Math.min(...k.offers) !== used_ms_ago) return { snapshot: null }
  k.taken = true; return { snapshot: { claim: 7, app: 'Notes', title: 'Shopping list', mime: 'image/png', size: picture.length, text: k.text } }
})
fn('snapshots::read', ({ id, claim, offset = 0 }) => { if (claim !== 7 || !kept.get(id)?.taken) throw new Error('gone'); return { data: picture.subarray(offset, offset + 50_000).toString('base64') } })
fn('snapshots::done', ({ id }) => ({ forgotten: kept.delete(id) }))
for (const e of ['on-snapshot', 'on-session-started', 'on-session-stopped', 'on-activity', 'on-acted', 'on-session-changed', 'on-pointer', 'on-frame-changed']) iii.registerFunction(`computer::${e}`, async (input) => input)
iii.registerFunction('computer::ui-content', async ({ path }) => { const file = path.split('/').pop(); return { content: readFileSync(join(tree, 'computer/ui/dist', file), 'utf8'), content_type: file.endsWith('.js') ? 'text/javascript' : 'text/css' } })
for (const [kind, file] of [['script', 'page.js'], ['style', 'styles.css']]) iii.observe({ function_id: 'ade::ui::asset', args: { kind, path: `computer/${file}` } }, 'computer::ui-content')
const press = (id, text = null) => { kept.set(id, { offers: [], text }); return iii.call({ function_id: 'computer::on-snapshot', payload: { id, timestamp: Date.now() } }) }
const until = async (what, good, seconds = 12) => { for (let i = 0; i < seconds * 10; i++) { if (await good()) return true; await new Promise((r) => setTimeout(r, 100)) } return false }

for (const size of ['desktop', 'phone']) {
  calls.length = 0
  const context = await browser.newContext({ viewport: size === 'phone' ? { width: 390, height: 844 } : { width: 1180, height: 820 }, colorScheme: 'dark', deviceScaleFactor: 2, hasTouch: size === 'phone' })
  const open = async () => { const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on('pageerror', (e) => is(`${size}: no exception`, false, e.message)); page.on('console', (m) => { if (/SnapShot/.test(m.text())) console.log('console:', m.text().slice(0, 300)) }); await page.goto(`${web}/`, { timeout: 60_000 }); return page }
  const ready = (n) => until('', () => calls.filter((c) => c.id === 'snapshots::waiting').length >= n, 60)
  const tile = async (page) => await page.getByText('Image #1').count() > 0
  let page
  try {
    const other = await open(); page = await open(); await ready(2)
    await other.mouse.click(5, 5); await page.waitForTimeout(300); await page.bringToFront(); await page.mouse.click(5, 5); await page.waitForTimeout(500)
    await press(`${size}-1`, 'Bread\nButter\nTomatoes\nBasil')
    is(`${size}: it lands in the chat used last`, await until('', async () => tile(page)), await page.locator('body').innerText())
    is(`${size}: with its text as a file`, await page.getByText('Notes – Shopping list.txt').count() > 0)
    await page.waitForTimeout(800); await page.screenshot({ path: `${shots}/${size}-draft.png` })
    is(`${size}: and in no other`, !(await tile(other)))
    is(`${size}: the worker is told it arrived`, await until('', () => kept.size === 0), [...kept.keys()])
    is(`${size}: picture and text, whole`, calls.filter((c) => c.id === 'snapshots::read').at(-1)?.offset === Math.floor((picture.length - 1) / 50_000) * 50_000, calls.slice(-4))
    await other.close(); await page.close()
    kept.set(`${size}-2`, { offers: [], text: null })
    page = await open()
    is(`${size}: one that waited lands in the page opened next`, await until('', async () => tile(page), 40), await page.locator('body').innerText())
  } catch (e) { is(`${size}: clicked through`, false, e.message) }
  await page?.screenshot({ path: `${shots}/${size}-end.png` }).catch(() => {}); await context.close()
}

// The example worker, word for word as in computer/README.md.
const readme = readFileSync(join(tree, 'computer/README.md'), 'utf8')
const example = readme.split('### Into another worker')[1].split('```js\n')[1].split('```')[0]
const took = join(folder, 'took'); mkdirSync(took); process.chdir(took)
const bugs = registerWorker(url, { workerName: 'bugs' })
new Function('iii', 'writeFile', example)(bugs, writeFile)
let refuse = false
bugs.registerFunction('other::take', async () => { if (refuse) throw new Error('the disk is full'); return {} }, { description: 'Another one', metadata: { snapshot_receiver: { title: 'Design notes' } } })
const LONG = 'A title that is as long as one may be: 40'.slice(0, 40), wide = registerWorker(url, { workerName: 'a-worker-with-a-rather-long-name-of-its-own' })
wide.registerFunction('wide::take', async () => ({}), { description: 'A third one', metadata: { snapshot_receiver: { title: LONG } } })
await until('', async () => { const all = await iii.call({ function_id: 'engine::functions::list', payload: { include_internal: true } }); return JSON.stringify(all).includes(LONG) })
await until('', async () => { const all = await iii.call({ function_id: 'engine::functions::list', payload: { include_internal: true } }); return JSON.stringify(all).includes('Design notes') })

for (const size of ['desktop', 'phone']) {
  const context = await browser.newContext({ viewport: size === 'phone' ? { width: 390, height: 844 } : { width: 1180, height: 820 }, colorScheme: size === 'phone' ? 'light' : 'dark', deviceScaleFactor: 2, hasTouch: size === 'phone' })
  const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on('pageerror', (e) => is(`${size}: no exception`, false, e.message))
  const question = page.getByRole('group', { name: 'Where should this SnapShot go?' }), tile = async () => await page.getByText('Image #1').count() > 0
  const button = (name) => question.getByRole('button', { name, exact: true }), over = () => until('', async () => await question.count() === 0 && kept.size === 0)
  const files = () => readdirSync(took)
  try {
    calls.length = 0; await page.goto(`${web}/`, { timeout: 60_000 }); await until('', () => calls.some((c) => c.id === 'snapshots::waiting'), 60); await page.mouse.click(5, 5); await page.waitForTimeout(500)
    await press(`${size}-q1`, 'Bread'); await question.waitFor(); await page.waitForTimeout(500); await page.screenshot({ path: `${shots}/${size}-question.png` })
    is(`${size}: it asks, and names both`, await button('Into the chat').count() === 1 && await button('Send to Bug reports (worker bugs)').count() === 1 && await button('Send to Design notes (worker bugs)').count() === 1, await question.innerText())
    is(`${size}: it shows which picture`, await question.getByRole('img').evaluate((i) => i.naturalWidth > 100) && (await question.innerText()).includes('Notes – Shopping list, with the text of the window'), await question.innerText())
    is(`${size}: nothing went anywhere yet`, !(await tile()) && files().length === 0)
    const box = await question.boundingBox(), view = page.viewportSize()
    const cut = await question.locator('button').evaluateAll((all) => { const card = all[0].closest('[role=group]').getBoundingClientRect(); return all.filter((b) => { const words = document.createRange(); words.selectNodeContents(b); const [w, own] = [words.getBoundingClientRect(), b.getBoundingClientRect()]; return own.right > card.right || w.left < own.left - 1 || w.right > own.right + 1 || w.top < own.top - 1 || w.bottom > own.bottom + 1 }).map((b) => b.innerText) })
    is(`${size}: no name is cut off, not even a long one`, cut.length === 0 && (await question.innerText()).includes('of-its-)'), [cut, await question.innerText()])
    is(`${size}: whole on the screen`, box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, box)
    await button('Send to Bug reports (worker bugs)').click(); is(`${size}: the question is gone after it`, await over(), [...kept.keys()])
    is(`${size}: the README's worker has the whole picture`, files().length === 1 && readFileSync(join(took, files()[0])).equals(picture), files())
    is(`${size}: and the chat has none`, !(await tile()))

    refuse = true; await press(`${size}-q2`); await question.waitFor(); await page.waitForTimeout(700); await button('Send to Design notes (worker bugs)').click(); await question.getByText('did not say that it has it').waitFor()
    is(`${size}: it says why one didn't take it`, (await question.innerText()).includes('Design notes did not say that it has it: the disk is full'), await question.innerText())
    await page.screenshot({ path: `${shots}/${size}-refused.png` }); refuse = false
    await button('Into the chat').click(); is(`${size}: then into the chat`, await until('', tile) && await over())
    // Two at once: a double click on the cross throws away one of them.
    await press(`${size}-q3`); await question.waitFor(); await press(`${size}-q4`); await question.getByText('1 more after this one').waitFor(); await page.waitForTimeout(700); await page.screenshot({ path: `${shots}/${size}-two.png` })
    await button('Discard this SnapShot').dblclick(); await page.waitForTimeout(700)
    is(`${size}: a double click answers one question`, await question.count() === 1 && await question.getByText('more after this one').count() === 0)
    await button('Discard this SnapShot').click(); is(`${size}: or nowhere`, await over() && files().length === 1 && await page.getByText('Image #2').count() === 0)
  } catch (e) { is(`${size}: clicked through with a receiver`, false, e.message); await page.screenshot({ path: `${shots}/${size}-failed.png` }).catch(() => {}) }
  for (const f of files()) rmSync(join(took, f)); kept.clear(); await context.close()
}
await browser.close(); console.log(failed ? `${failed} failed` : 'all good'); process.exit(failed ? 1 : 0)
