// Chats at a made-up provider's usage limit, in a running iii: released workers from the registry, the
// harness and provider-openai of this checkout beside them, the console's page from source.
// Runs from ade/web (Playwright, Vite). Without HARNESS_BIN it only checks that the stack stands.
import { chromium } from '@playwright/test'
import { execFile, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'

const { III_BIN, HARNESS_BIN, PROVIDER_BIN, SESSION_MANAGER_BIN, PICS } = process.env
const BASE = Number(process.env.BASE_PORT ?? 49700)
const [ENGINE, CONSOLE, MODEL, WEB, ROWS] = [0, 1, 2, 3, 4].map((n) => BASE + n)
const engine = `ws://127.0.0.1:${ENGINE}`
const dir = mkdtempSync(path.join(process.env.RUNNER_TEMP ?? '/tmp', 'n32-try-'))
const home = path.join(dir, 'home')
mkdirSync(path.join(home, '.iii'), { recursive: true })
mkdirSync(path.join(dir, 'agents'))
// On a Mac that has the released workers already.
if (process.env.PACKAGES) {
  mkdirSync(path.join(home, '.iii/compose'), { recursive: true })
  symlinkSync(process.env.PACKAGES, path.join(home, '.iii/compose/packages'))
}
mkdirSync(PICS, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const clock = (ms) => new Date(ms).toISOString().slice(11, 19)
/** Past midnight the page says "tomorrow 00:03". */
const carriesOn = (at, before = '') => new RegExp(`${before.replace('.', '\\.')}Carries on (at|tomorrow) ${at}`)
const say = (...words) => console.log(clock(Date.now()), ...words)

/* ── the made-up provider: each chat's answers, in order; after them it answers ── */
const MODEL_ID = 'gpt-6.3-astra'
const NO_TIME = {}
const plans = { Plain: [], Figs: [], Grapes: [], Herbs: [], Iris: [] }
/** What the provider answers for a chat, as long as it stands here. */
const ill = new Map()
const asked = [] // { name, at, gave }
createServer(async (req, res) => {
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'GET') return json(200, { object: 'list', data: [{ id: MODEL_ID, object: 'model' }] })
  let raw = ''
  for await (const part of req) raw += part
  const body = JSON.parse(raw || '{}')
  const text = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(' '))
  const said = (body.messages ?? []).filter((m) => m.role === 'user').map((m) => text(m.content))
  const naming = said.some((t) => t.startsWith('First message:'))
  const name = Object.keys(plans).find((n) => said.some((t) => t.includes(`about ${n}`)))
  const step = naming || !name ? undefined : plans[name].shift()
  if (!naming) asked.push({ name, at: Date.now(), gave: step ? JSON.stringify(step) : 'answer' })
  if (!naming && ill.has(name)) {
    say('provider', name, ill.get(name))
    return json(ill.get(name), { error: { message: ill.get(name) === 401 ? 'Incorrect API key provided' : 'The server is down' } })
  }
  if (step) say('provider', name, JSON.stringify(step))
  if (step?.cap) return json(429, { error: { code: 'spend_limit_reached' } }, { 'retry-after': '3600' })
  if (step?.cooldown) return json(429, { error: { code: 'model_cooldown', message: 'All accounts are resting' } }, { 'retry-after': String(step.cooldown) })
  if (step) return json(429, { error: { type: 'usage_limit_reached', message: 'made-up limit', ...(step.in ? { resets_in_seconds: step.in } : {}) } })
  const answer = naming ? JSON.stringify({ title: name ?? 'A chat', description: 'Made up' }) : `Here is what I know about ${name}.`
  const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
  const base = { id: 'made-up', created: 1, model: body.model }
  if (!body.stream) return json(200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }], usage })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (choices, more = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...more })}\n\n`)
  send([{ index: 0, delta: { content: answer }, finish_reason: null }])
  send([{ index: 0, delta: {}, finish_reason: 'stop' }])
  send([], { usage })
  res.end('data: [DONE]\n\n')
}).listen(MODEL, '127.0.0.1')
const askedFor = (name) => asked.filter((a) => a.name === name)

/* ── the stack ── */
const own = { harness: HARNESS_BIN, 'provider-openai': PROVIDER_BIN, 'session-manager': SESSION_MANAGER_BIN }
const released = { state: '0.23.5', queue: '0.22.6', cron: '0.22.4', 'iii-directory': '1.5.2', 'session-manager': '1.7.4', 'context-manager': '1.4.2', ade: '1.18.1', 'llm-router': '1.7.4', 'provider-openai': '1.3.15', harness: '1.27.1' }
const override = {
  'iii-directory': { skills_folder: 'data/skills', agents_folder: 'agents', claude_skills_folder: '', registry_search: false, auto_download: false },
  ade: { http_host: '127.0.0.1', http_port: CONSOLE, http_port_up_to: CONSOLE },
  'llm-router': { providers: { openai: { api_key: 'made-up', api_url: `http://127.0.0.1:${MODEL}/v1/chat/completions` } } },
}
const containers = Object.fromEntries(
  Object.entries(released)
    .filter(([worker]) => !own[worker])
    .map(([worker, version]) => [worker, { worker: `package://${worker}`, version, ...(override[worker] ? { config_override: override[worker] } : {}) }]),
)
// JSON is YAML.
writeFileSync(path.join(dir, 'worker-compose.yaml'), JSON.stringify({ namespace: 'default', startup_timeout: '180s', stop_timeout: '10s', engine: { url: engine }, containers }, null, 1))
const children = new Set()
const start = (name, command, args, options = {}) => {
  const log = openSync(path.join(PICS, `${name}.log`), 'a')
  const child = spawn(command, args, { cwd: dir, stdio: ['ignore', log, log], env: { HOME: home, PATH: process.env.PATH, LANG: 'en_US.UTF-8', III_TELEMETRY_ENABLED: 'false', III_CONSOLE_ONBOARDING_AUTO_OPEN: 'false', RUST_LOG: 'info', ...options.env }, ...(options.cwd ? { cwd: options.cwd } : {}) })
  children.add(child)
  child.once('exit', () => children.delete(child))
  return child
}
const call = (id, payload = {}) =>
  new Promise((resolve, reject) =>
    execFile(III_BIN, ['call', '--engine', engine, id, '--json', JSON.stringify(payload)], { env: { HOME: home, PATH: process.env.PATH, III_TELEMETRY_ENABLED: 'false' }, timeout: 20_000, maxBuffer: 1 << 26 }, (error, out, err) => {
      if (error) return reject(new Error(`${id}: ${(err || out || error.message).trim().slice(0, 400)}`))
      try { resolve(JSON.parse(out)) } catch { resolve(out.trim()) }
    }),
  )
// The end of every log: compose's and our programs' in PICS, each released worker's beside the engine's.
const logs = path.join(dir, '.iii/compose')
const printLogs = () => {
  const files = [PICS, logs].filter((at) => existsSync(at)).flatMap((at) => readdirSync(at, { recursive: true }).map((name) => path.join(at, name)))
  for (const file of files.filter((name) => name.endsWith('.log') && statSync(name).size > 0)) {
    console.log(`── the end of ${path.basename(file)} ──\n${readFileSync(file, 'utf8').split('\n').slice(-25).join('\n')}`)
  }
}
const until = async (what, read, seconds = 60) => {
  const end = Date.now() + seconds * 1000
  let last
  while (Date.now() < end) {
    try { const got = await read(); if (got) return got; last = got } catch (error) { last = error.message }
    await sleep(1000)
  }
  throw new Error(`never within ${seconds} s: ${what} (${JSON.stringify(last)?.slice(0, 300)})`)
}

/* ── what is checked ── */
const results = []
const check = (what, good, seen = '') => {
  results.push(good)
  say(good ? 'ok   ' : 'FAIL ', what, good ? '' : `-> ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`)
}
const part = async (what, run) => {
  try { await run() } catch (error) { check(what, false, error.message.split('\n').slice(0, 3).join(' ')) }
}
let browser
try {
  start('compose', III_BIN, ['compose', '--up', '-f', 'worker-compose.yaml'])
  await until('the router answers', () => call('router::provider::list').then(Boolean), 240)
  if (SESSION_MANAGER_BIN) start('session-manager', SESSION_MANAGER_BIN, ['--url', engine])
  if (PROVIDER_BIN) start('provider-openai', PROVIDER_BIN, ['--url', engine])
  const startHarness = () => (HARNESS_BIN ? start('harness', HARNESS_BIN, ['--url', engine]) : null)
  let harness = startHarness()
  const settings = await until('the harness answers', () => call('harness::chat-settings::get'), 90)
  await until('the made-up model is listed', async () => JSON.stringify(await call('router::models::list')).includes(MODEL_ID), 60)
  say('stack is up; limits:', JSON.stringify(settings.limits ?? null))

  start('web', process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(WEB), '--strictPort'], { cwd: process.cwd(), env: { III_ENGINE_URL: engine, III_CONSOLE_URL: `http://127.0.0.1:${CONSOLE}` } })
  if (process.env.ROWS_WEB) start('rows', process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(ROWS), '--strictPort'], { cwd: process.env.ROWS_WEB, env: { III_ENGINE_URL: engine, III_CONSOLE_URL: `http://127.0.0.1:${CONSOLE}` } })
  const url = `http://localhost:${WEB}/`
  await until('Vite answers', () => fetch(url).then((r) => r.ok), 60)
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', locale: 'en-GB', timezoneId: 'UTC' })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (e) => check('no error on the page', false, e.message))
  await page.goto(url, { timeout: 90_000 })
  await page.getByLabel('message composer').waitFor({ timeout: 60_000 })
  const shot = (name) => page.screenshot({ path: path.join(PICS, `${name}.png`) })
  const line = page.locator('[data-thread-now]')
  const lineSays = (text, seconds = 20) => line.filter({ hasText: text }).first().waitFor({ timeout: seconds * 1000 })
  const cardSays = () => page.locator('[data-message-role="turn-failure"]').first().innerText()
  const button = (name) => line.getByRole('button', { name, exact: false })

  // The chat list of another pull request, on the same chats.
  let list
  if (process.env.ROWS_WEB) {
    await until('the second page answers', () => fetch(`http://localhost:${ROWS}/`).then((r) => r.ok), 60)
    list = await context.newPage()
    list.setDefaultTimeout(20_000)
    list.on('pageerror', (e) => check('no error on the page with the rows', false, e.message))
    await list.goto(`http://localhost:${ROWS}/`, { timeout: 90_000 })
    await list.getByLabel('message composer').waitFor({ timeout: 60_000 })
  }
  const rowSays = async (name, what, words) => {
    if (!list) return
    const label = list.locator(`[data-conversation-id="${chats[name]}"] [data-status]`).first()
    await label.filter({ hasText: words }).waitFor().catch(() => {})
    const seen = (await label.count()) ? (await label.innerText()).replace(/\s+/g, ' ').trim() : 'no status'
    check(`the row of ${name} ${what}: "${seen}"`, words instanceof RegExp ? words.test(seen) : seen.includes(words), seen)
  }
  // One second after the list is there, without waiting for the word to come.
  const rowSaysSoon = async (name, what, words) => {
    const label = list.locator(`[data-conversation-id="${chats[name]}"] [data-status]`).first()
    await label.waitFor()
    const seen = []
    const end = Date.now() + 6_000
    while (Date.now() < end) {
      const now = (await label.innerText()).replace(/\s+/g, ' ').trim()
      if (seen.at(-1)?.now !== now) seen.push({ now, after: 6_000 - (end - Date.now()) })
      await sleep(100)
    }
    const late = seen.filter(({ now }, i) => !words.test(now) && (seen[i + 1]?.after ?? 6_000) > 1_000)
    check(`the row of ${name} ${what}: ${seen.map(({ now, after }) => `"${now}" at ${after} ms`).join(', ')}`, late.length === 0 && words.test(seen.at(-1).now), seen)
  }
  // Every word a row says from now on, also one that stands for a single frame.
  const follow = (name) => list?.evaluate((id) => {
    const said = ((window.__said ??= {})[id] = [])
    const look = () => {
      const row = document.querySelector(`[data-conversation-id="${id}"]`)
      const word = row?.querySelector('[data-status]')?.textContent?.trim() ?? (row ? '' : null)
      if (word !== null && said.at(-1) !== word) said.push(word)
    }
    look()
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
  }, chats[name])
  const neverLimited = async (name, what) => {
    if (!list) return
    const said = await list.evaluate((id) => window.__said[id], chats[name])
    check(`the row of ${name} ${what}: ${said.map((word) => `"${word}"`).join(', ')}`, said.length > 1 && !said.some((word) => /Limited|Failed/.test(word)), said)
  }
  const listShot = (name) => list?.screenshot({ path: path.join(PICS, `${name}.png`) })

  const chats = {}
  const send = async (name) => {
    const { session_id } = await call('harness::send', { message: `Tell me about ${name}`, model: MODEL_ID, provider: 'openai', session: { title: name } })
    chats[name] = session_id
  }
  const open = async (name) => {
    await page.getByRole('button', { name: new RegExp(`^open .*${name}`) }).first().click()
    await page.getByText(`Tell me about ${name}`).first().waitFor()
  }
  const record = async (name) => (await call('harness::usage-limits::list', { session_id: chats[name] })).waits[0]
  const status = (name) => call('harness::status', { session_id: chats[name] })
  const answered = async (name) => JSON.stringify(await call('session::messages', { session_id: chats[name] })).includes(`Here is what I know about ${name}.`)

  await part('a chat opens and shows its message', async () => {
    await send('Plain')
    await until('the plain chat is answered', () => asked.length > 0, 60)
    await open('Plain')
    check('a chat opens and shows its message', true)
    await shot('0-plain')
  })
  if (!HARNESS_BIN) throw new Error('only the stack was to be checked')

  const waits = (name) => status(name).then((s) => s.waiting_for_provider)
  const sendForNobody = async (name, carry_on = true) => {
    const { session_id } = await call('harness::send', { message: `Tell me about ${name}`, model: MODEL_ID, session: { title: name }, options: { carry_on } })
    chats[name] = session_id
  }
  const messages = async (name) => (await call('session::messages', { session_id: chats[name] })).messages ?? []
  const people = async (name) => (await messages(name)).filter((m) => (m.message ?? m).role === 'user').length

  // 1. The provider is down for a while: the chat waits, says so, and goes on by itself.
  await part('a provider that is away', async () => {
    ill.set('Figs', 503)
    await sendForNobody('Figs')
    const wait = await until('Figs waits for its provider', () => waits('Figs'), 180)
    check('it waits for a provider that is away', wait.reason === 'provider_away' && wait.tries === 0, wait)
    check('and not at a limit', !('waiting_for_limit' in (await status('Figs'))))
    await open('Figs')
    await lineSays(/The provider gave no answer\. Tries again (at|tomorrow) \d\d:\d\d/)
    check('the chat says so and until when', true)
    check('its dot does not say error', /waiting/.test(await page.locator('span.sr-only[role="status"]').allInnerTexts().then((t) => t.join(' '))), 'no "waiting"')
    check('the card asks for nothing', /iii tries again by itself/.test(await cardSays()) && !/try again\./i.test(await cardSays()), await cardSays())
    await shot('1-away-dark')
    // From the list now, not from the event.
    await page.reload()
    await open('Figs')
    await lineSays(/The provider gave no answer\. Tries again (at|tomorrow) \d\d:\d\d/)
    check('and after a reload too', true)
    await page.emulateMedia({ colorScheme: 'light' })
    await sleep(1000)
    await shot('1-away-light')
    await page.setViewportSize({ width: 390, height: 800 })
    await sleep(500)
    await shot('1-away-phone')
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.emulateMedia({ colorScheme: 'dark' })
    ill.delete('Figs')
    await until('Figs is answered by itself', () => answered('Figs'), 240)
    check('it went on by itself, with one message of the person', (await people('Figs')) === 1, await people('Figs'))
    await page.getByText('Here is what I know about Figs.').first().waitFor()
    check('the line is gone', (await line.count()) === 0)
    await shot('2-went-on')
  })

  // 2. A sign-in that ended: somebody signs in, then presses.
  await part('a sign-in that ended', async () => {
    ill.set('Grapes', 401)
    await sendForNobody('Grapes')
    const wait = await until('Grapes waits for a sign-in', () => waits('Grapes'), 180)
    check('it waits for a sign-in', wait.reason === 'signed_out', wait)
    await open('Grapes')
    await lineSays(/A new sign-in is needed\. Tries again/)
    check('a sign-in is still the person\'s to do', !/tries again by itself/.test(await cardSays()), await cardSays())
    await shot('3-signed-out')
    ill.delete('Grapes')
    await button('Try now').click()
    await until('Grapes is answered', () => answered('Grapes'), 60)
    check('"Try now" runs the same message again', (await people('Grapes')) === 1, await people('Grapes'))
    await until('the line goes', async () => (await line.count()) === 0, 20)
    check('and the line goes', true)
  })

  // 3. Somebody doesn't want it to.
  await part('a wait that is ended', async () => {
    ill.set('Herbs', 503)
    await sendForNobody('Herbs')
    await until('Herbs waits', () => waits('Herbs'), 180)
    await open('Herbs')
    await lineSays('The provider gave no answer')
    await button("Don't wait").click()
    await until('the line goes', async () => (await line.count()) === 0, 20)
    const now = await status('Herbs')
    check('"Don\'t wait" ends it, and the failure stands', !now.waiting_for_provider && now.status === 'failed' && !!now.failure?.code, now)
    await shot('4-ended')
  })

  // 4. A person's own message: as ever.
  await part('without the option', async () => {
    ill.set('Iris', 503)
    await sendForNobody('Iris', false)
    await until('Iris failed', async () => (await status('Iris')).status === 'failed', 180)
    check('it does not wait', !(await waits('Iris')))
    await open('Iris')
    await sleep(3000)
    check('and no line says so', (await line.count()) === 0)
  })
} catch (error) {
  if (HARNESS_BIN || !/only the stack/.test(error.message)) {
    check('the try ran to its end', false, error.message)
    printLogs()
  }
} finally {
  await browser?.close().catch(() => {})
  for (const child of children) child.kill('SIGINT')
  await sleep(6_000)
  for (const child of children) child.kill('SIGKILL')
}
if (existsSync(logs)) cpSync(logs, path.join(PICS, 'workers'), { recursive: true, filter: (from) => statSync(from).isDirectory() ? !from.endsWith('packages') : from.endsWith('.log') })
writeFileSync(path.join(PICS, 'asked.json'), JSON.stringify(asked.map((a) => ({ ...a, at: clock(a.at) })), null, 1))
const failed = results.filter((good) => !good).length
console.log(`${results.length - failed} of ${results.length} good`)
process.exit(failed ? 1 : 0)
