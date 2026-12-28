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
const say = (...words) => console.log(clock(Date.now()), ...words)

/* ── the made-up provider: each chat's answers, in order; after them it answers ── */
const MODEL_ID = 'gpt-6.3-astra'
const NO_TIME = {}
const plans = {
  Quince: [{ in: 150 }], // sent before the switch is on
  Apples: [{ in: 170 }], // nobody looks at it
  Berries: [{ in: 170 }], // told not to wait
  Cherries: [NO_TIME, { in: 3600 }], // no time, then a new one
  Dates: [{ cooldown: 3600 }], // a gateway with no account left; tried at once by hand
  Elder: [{ cap: true }], // money, not a limit
}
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

  // 1. The setting is off: it says when the limit is back, and starts only when asked to.
  await part('the switch is off', async () => {
    check('carrying on is off at first', settings.limits?.carry_on === false, settings.limits)
    await send('Quince')
    const wait = await until('Quince stands at its limit', () => record('Quince'))
    check('it does not wait by itself', wait.state === 'off' && wait.can_carry_on, wait)
    check('status says nothing of waiting', !('waiting_for_limit' in (await status('Quince'))))
    await open('Quince')
    const at = clock(wait.resets_at_ms).slice(0, 5)
    await lineSays(`Usage limit reached. Back at ${at}`)
    await shot('1-off-dark')
    await button('Carry on at').click()
    await lineSays(`Carries on at ${at}`)
    check('a press makes this one chat wait', (await record('Quince')).by === 'person')
  })

  // 2. The switch in Settings.
  await part('the switch in Settings', async () => {
    const settingsPage = await context.newPage()
    await settingsPage.goto(`${url}#/configuration`)
    const toggle = settingsPage.getByRole('switch', { name: 'Carry on after a usage limit' })
    await toggle.waitFor()
    await toggle.scrollIntoViewIfNeeded()
    check('the switch is off', (await toggle.getAttribute('aria-checked')) === 'false')
    await toggle.click()
    await until('the harness has the setting', async () => (await call('harness::chat-settings::get')).limits.carry_on, 15)
    await settingsPage.screenshot({ path: path.join(PICS, '2-settings.png') })
    check('the switch reaches the harness', true)
    await settingsPage.close()
  })

  // 3. It is on: five chats at once.
  await part('five chats at their limits', async () => {
    for (const name of ['Apples', 'Berries', 'Cherries', 'Dates', 'Elder']) await send(name)
    const waits = {}
    for (const name of ['Apples', 'Berries', 'Cherries', 'Dates']) waits[name] = await until(`${name} waits`, async () => { const w = await record(name); return w?.state === 'waiting' && w })
    const { waiting_for_limit: waiting, status: how, failure } = await status('Apples')
    check('status says that Apples waits, and until when', how === 'failed' && failure.code === 'llm.usage_limit' && waiting?.provider_named === true && waiting.until_ms === waits.Apples.due_at_ms, { how, failure, waiting })
    check('without a time it tries in two minutes', waits.Cherries.step === 0 && Math.abs(waits.Cherries.due_at_ms - waits.Cherries.since_ms - 120_000) < 2_000, waits.Cherries)
    check("a gateway's Retry-After is the time", Math.abs(waits.Dates.due_at_ms - Date.now() - 3_600_000) < 60_000, waits.Dates)
    await until('Elder has failed', async () => (await status('Elder')).status === 'failed')
    check('a used-up spend cap waits for nothing', !(await record('Elder')) && askedFor('Elder').length >= 1, await record('Elder'))

    await open('Berries')
    const at = clock(waits.Berries.due_at_ms).slice(0, 5)
    await lineSays(`Usage limit reached. Carries on at ${at}`)
    await rowSays('Berries', 'says until when it waits, as the harness has it', `Waits until ${at}`)
    await rowSays('Apples', 'does too, though nobody opened it', `Waits until ${clock(waits.Apples.due_at_ms).slice(0, 5)}`)
    await rowSays('Elder', 'waits for nothing', /^(Limited|Failed)/)
    await listShot('7-rows-wait')
    const card = page.locator('[data-message-role="turn-failure"]').first()
    await card.waitFor()
    check('the failure does not ask for the person', !/Action needed/.test(await card.innerText()), await card.innerText())
    await shot('3-waits-dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await shot('3-waits-light')
    await page.setViewportSize({ width: 390, height: 844 })
    await sleep(800)
    await shot('3-waits-phone')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.setViewportSize({ width: 1280, height: 800 })
    await button("Don't wait").click()
    await lineSays(`Back at ${at}`)
    check('"Don\'t wait" holds', (await record('Berries')).state === 'off')
    await rowSays('Berries', 'says Limited after "Don\'t wait", without a reload', /^Limited/)
    await listShot('8-rows-after-dont-wait')
    if (list) {
      const first = list
      await list.reload({ timeout: 90_000 })
      await list.getByLabel('message composer').waitFor({ timeout: 60_000 })
      await rowSaysSoon('Berries', 'still says so after a reload, within a second', /^Limited/)
      const other = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'en-GB', timezoneId: 'UTC' })
      list = await other.newPage()
      list.setDefaultTimeout(20_000)
      await list.goto(`http://localhost:${ROWS}/`, { timeout: 90_000 })
      await list.getByLabel('message composer').waitFor({ timeout: 60_000 })
      await rowSaysSoon('Berries', 'says so on another device, within a second', /^Limited/)
      await rowSays('Elder', 'at the used-up spend cap, on another device', /^(Limited|Failed)/)
      await listShot('9-rows-on-another-device')
      await other.close()
      list = first
    }

    await open('Cherries')
    await lineSays(`Tries again at ${clock(waits.Cherries.due_at_ms).slice(0, 5)}`)
    await shot('4-no-time')

    await open('Dates')
    await follow('Dates')
    await button('Try now').click()
    await until('Dates is answered', () => answered('Dates'))
    await line.filter({ hasText: 'Usage limit' }).waitFor({ state: 'hidden' })
    check('"Try now" starts at once, and the line is gone', askedFor('Dates').length === 2 && !(await record('Dates')))
    await sleep(1500)
    await neverLimited('Dates', 'never says Limited while a person tries again')
    await follow('Quince')
  })

  // 4. Nobody looks, and the harness dies in between.
  await part('a restart while chats wait', async () => {
    await page.goto('about:blank')
    const before = { Apples: await record('Apples'), Quince: await record('Quince') }
    harness.kill('SIGKILL')
    await sleep(10_000)
    harness = startHarness()
    await until('the harness is back', () => call('harness::chat-settings::get'), 90)
    for (const name of ['Apples', 'Quince']) {
      const after = await record(name)
      check(`${name} still waits, until the same time`, after?.state === 'waiting' && after.due_at_ms === before[name].due_at_ms, after)
    }
    check('the setting is still on', (await call('harness::chat-settings::get')).limits.carry_on)
    for (const name of ['Quince', 'Apples']) {
      const due = before[name].due_at_ms
      await until(`${name} carried on`, () => answered(name), Math.max(5, (due - Date.now()) / 1000) + 90)
      const calls = askedFor(name)
      const late = (calls[1].at - due) / 1000
      check(`${name} carried on by itself, once, ${late.toFixed(1)} s after its time`, calls.length === 2 && late >= 0 && late < 70, calls)
      if (name === 'Quince') { await sleep(1500); await neverLimited(name, 'never says Limited while it carries on by itself') }
      const messages = (await call('session::messages', { session_id: chats[name] })).messages
      const own = messages.filter((m) => m.message?.role === 'user').length
      check(`${name} has the person's message once`, own === 1, own)
      // The answer is in the chat a moment before its turn has ended.
      const seen = Date.now(); let left = await record(name)
      while (left && Date.now() - seen < 10_000) { await sleep(100); left = await record(name) }
      check(`${name} stands at no limit any more, ${Date.now() - seen} ms after its answer was seen`, !left, left)
      await rowSays(name, 'has no wait any more after its answer', /^(?!.*(Waits|Limited|Failed))/)
    }
  })

  // 5. What was told not to wait did not; what had no time got one.
  await part('afterwards', async () => {
    await until('Cherries was refused with a new time', async () => { const w = await record('Cherries'); return askedFor('Cherries').length === 2 && w?.state === 'waiting' && w.step === undefined }, 180)
    await page.goto(url)
    await page.getByLabel('message composer').waitFor({ timeout: 60_000 })
    await open('Cherries')
    await lineSays(`Carries on at ${clock((await record('Cherries')).due_at_ms).slice(0, 5)}`)
    const back = (await record('Berries')).resets_at_ms
    await sleep(Math.max(0, back + 65_000 - Date.now()))
    check('Berries did not start by itself', askedFor('Berries').length === 1 && !(await answered('Berries')), askedFor('Berries'))
    await open('Berries')
    await lineSays('The limit is back')
    check('the card asks for nothing once the limit is back', !/Action needed|Wait for/.test(await cardSays()), await cardSays())
    await shot('5-back')
    await button('Try now').click()
    await until('Berries is answered', () => answered('Berries'))
    check('and does when asked', askedFor('Berries').length === 2)
    await open('Apples')
    await page.getByText('Here is what I know about Apples.').first().waitFor()
    check('nor once the chat has gone on', !/Action needed|Wait for/.test(await cardSays()), await cardSays())
    await shot('6-carried-on')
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
