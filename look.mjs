import { chromium, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const { III_ENGINE_BIN, III_URL, PROJECT, FIXTURE, RUNNER_TEMP } = process.env
const pictures = RUNNER_TEMP + '/pictures'
mkdirSync(pictures, { recursive: true })
const call = (id, args) => JSON.parse(execFileSync(III_ENGINE_BIN,
  ['call', '--engine', III_URL, id, '--json', JSON.stringify(args)],
  { encoding: 'utf8', timeout: 30000 }))
const loop = 'for i in 1 2 3 4 5 6; do echo line $i; sleep 2; done'
const key = 'EXAMPLE-KEY-4792'
const browser = await chromium.launch()
let mask
const checks = new Set(['live lines and complete result', 'light and dark pictures',
  'record and undo', 'mask arrives during command', 'masked from start'])
function pass(name) {
  assert(checks.delete(name))
  console.log('PASS', name)
}
const poll = fn => expect.poll(fn, { timeout: 30000, intervals: [150, 250, 500] })
function send(command, session_id) {
  writeFileSync(PROJECT + '/command', command)
  return call('harness::send', {
    session_id, message: session_id ? 'Print six lines, two seconds apart.' : 'Update note.txt.',
    model: 'fixture-model', provider: 'scripted',
    options: { metadata: { fs_scope: { root: PROJECT } },
      functions: { allow: ['shell::exec'], deny: [], expose: 'native' } }
  })
}
async function complete({session_id}) {
  await poll(() => call('harness::status', {session_id}).status).toBe('completed')
}
async function open(theme, title, session) {
  const page = await browser.newPage({ viewport: {width: 1280, height: 840}, colorScheme: theme, deviceScaleFactor: 2 })
  await page.addInitScript(t => localStorage.setItem('iii-theme', t), theme)
  await page.goto('http://127.0.0.1:27633/', {waitUntil:'domcontentloaded', timeout:180000})
  const chat = page.locator('[data-chat-session-id="' + session + '"]')
  await page.getByRole('button', {name: new RegExp('^open ' + title, 'i')}).first().click({timeout:120000})
  await expect(chat).toBeVisible({timeout:30000})
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme)
  return {page, chat, theme}
}
async function expand({chat}) {
  const row = chat.locator('[data-function-id="shell::exec"][data-function-status="running"]').last()
  const toggle = row.locator('[data-message-action="toggle"]').first()
  await toggle.waitFor({ timeout: 10000 })
  const id = await row.getAttribute('data-message-id')
  assert(id)
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  const stable = chat.locator('[data-message-id="' + id + '"][data-function-id="shell::exec"]')
  await expect(stable.locator('.shui-card')).toBeVisible()
  return stable
}
async function final(row, text) {
  await expect(row).toHaveAttribute('data-function-status','done',{timeout:20000})
  const toggle = row.locator('[data-message-action="toggle"]').first()
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await expect(row.locator('.shui-card-body')).toContainText(text)
}
async function prepare(title, themes) {
  const {session_id} = call('session::create', {title, kind:'user', metadata:{
    cwd:PROJECT, working_dir:PROJECT, fs_scope:{root:PROJECT}
  }})
  call('session::append',{session_id,message:{role:'user',timestamp:Date.now(),content:[{type:'text',text:title}]}})
  const views = await Promise.all(themes.map(theme => open(theme,title,session_id)))
  return {session_id, views}
}
try {
  const recorder = () => call('engine::observers::list',{function_id:'harness::hook::on-post-call'})
    .observers.find(o => o.target.function_id === 'shell::turns::on-post-call' &&
      o.state === 'active' && o.args.changes_result === false)
  await poll(recorder).toBeTruthy()
  const live = await prepare('Watch a command run',['light','dark'])
  const sent = send(loop,live.session_id)
  await Promise.all(live.views.map(async view => {
    const row = await expand(view)
    const body = row.locator('.shui-card-body')
    await expect(body).toContainText('line 2',{timeout:8000})
    const first = Math.max(...Array.from((await body.innerText()).matchAll(/line (\d)/g), m => Number(m[1])))
    assert(first >= 2 && first < 6)
    await expect(body).toContainText('line ' + (first + 1))
    await expect(row).toHaveAttribute('data-function-status','running')
    await row.scrollIntoViewIfNeeded()
    await expect(body).toBeInViewport()
    await view.chat.screenshot({path:pictures + '/' + view.theme + '.png',scale:'device'})
    await expect(row).toHaveAttribute('data-function-status','running')
    await final(row,'line 1 line 2 line 3 line 4 line 5 line 6')
    await view.page.close()
  }))
  await complete(sent)
  pass('live lines and complete result')
  pass('light and dark pictures')

  const before = recorder()
  assert(Number.isInteger(before.fires))
  const note = PROJECT + '/note.txt'
  writeFileSync(note,'original')
  const {session_id,turn_id} = send('printf changed > note.txt')
  const args = {session_id,turn_id}
  await complete(args)
  assert.equal(readFileSync(note,'utf8'),'changed')
  await poll(() => {
    const {turn} = call('shell::turns::get',args)
    return Boolean(turn?.ended_at && turn.files.filter(f => /(^|\/)note\.txt$/.test(f.path)).length === 1)
  }).toBe(true)
  await poll(() => recorder()).toMatchObject({id:before.id, fires:before.fires + 1})
  const undo = call('shell::turns::revert',args)
  assert.equal(undo.failed,0)
  assert.equal(undo.reverted,1)
  assert.equal(readFileSync(note,'utf8'),'original')
  pass('record and undo')

  const middle = await prepare('Wait for the result',['light'])
  const turn = send(loop,middle.session_id)
  const row = await expand(middle.views[0])
  await expect(row.locator('.shui-card-body')).toContainText('line 2')
  mask = spawn(FIXTURE,['mask'],{stdio:'inherit'})
  await poll(() => existsSync(PROJECT + '/masked')).toBe(true)
  await expect(row.getByText('Output at the end',{exact:true})).toBeVisible()
  await expect(row).toHaveAttribute('data-function-status','running')
  await final(row,'Output replaced')
  await complete(turn)
  await middle.views[0].page.close()
  pass('mask arrives during command')

  const hidden = await prepare('Show the safe result',['light'])
  const [view] = hidden.views
  writeFileSync(PROJECT + '/sample.txt',key + '\n')
  await view.page.evaluate(value => {
    window.samples = {count:0, leak:false}
    const inspect = () => {
      window.samples.count++
      if (document.body.innerText.includes(value)) window.samples.leak = true
    }
    window.timer = setInterval(inspect,200)
    inspect()
  },key)
  const last = send('cat sample.txt; ' + loop,hidden.session_id)
  const safe = await expand(view)
  // No line was ever shown here, so the row stays as it is without this.
  await expect(safe.getByText('calling…',{exact:true})).toBeVisible()
  await final(safe,'Key replaced')
  await complete(last)
  const samples = await view.page.evaluate(value => {
    clearInterval(window.timer)
    return {...window.samples,final:document.body.innerText.includes(value)}
  },key)
  console.log('Page samples',samples.count)
  assert(samples.count >= 50 && !samples.leak && !samples.final)
  pass('masked from start')
} finally {
  for (const name of checks) console.error('FAIL',name)
  if (checks.size) for (const [i,page] of browser.contexts().flatMap(c => c.pages()).entries())
    await page.screenshot({path:pictures + '/failed-' + i + '.png'}).catch(() => {})
  mask?.kill('SIGINT')
  await browser.close()
}
