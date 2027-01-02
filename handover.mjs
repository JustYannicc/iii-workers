import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const expect = playwrightExpect.configure({ timeout: 30_000 })
const exec = promisify(execFile)
const engine = 'ws://127.0.0.1:27630'
const consoleUrl = 'http://127.0.0.1:27631/'
const cli = process.env.III_ENGINE_BIN
const bin = join(process.env.CARGO_TARGET_DIR, 'debug')
const dir = mkdtempSync(join(process.env.RUNNER_TEMP, 'handover-'))
const pictures = join(process.env.RUNNER_TEMP, 'pictures')
mkdirSync(pictures)
mkdirSync(join(dir, 'agents'))
const env = {
  ...process.env, III_URL: engine, III_ENGINE_URL: engine, III_ENGINE_WS_URL: engine,
  III_CONSOLE_URL: consoleUrl, III_CONSOLE_ONBOARDING_AUTO_OPEN: 'false',
}
const source = 'acp-reed'
const target = 'acp-finch'
const first = 'Keep the lighthouse blue.'
const reply = 'The lighthouse is blue.'
const next = 'Which colour did we choose?'
const answer = 'We chose blue.'

function script(key, value) {
  writeFileSync(join(dir, key + '.json'), JSON.stringify(value))
}

function agent(key, name, text) {
  script(key, { prompts: [{ updates: [
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
  ] }] })
  return {
    name, command: join(bin, 'fake-acp-agent'), args: [],
    env: {
      FAKE_ACP_SCRIPT: join(dir, key + '.json'),
      FAKE_ACP_LOG: join(dir, key + '.jsonl'),
    },
  }
}

function frames(key, method) {
  return readFileSync(join(dir, key + '.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(frame => frame.method === method)
}

function prompts(key) {
  return frames(key, 'session/prompt').map(frame =>
    frame.params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n'))
}

function local(name, start_after, config_override = {}) {
  mkdirSync(join(dir, name))
  return {
    worker: 'path://./' + name, scripts: { run: join(bin, name) },
    start_after, config_override,
  }
}

const containers = {
  state: { worker: 'package://state', version: '0.23.5' },
  queue: { worker: 'package://queue', version: '0.22.6' },
  cron: { worker: 'package://cron', version: '0.22.4' },
  'iii-directory': {
    worker: 'package://iii-directory', version: '1.5.2',
    config_override: {
      skills_folder: 'data/skills', agents_folder: 'agents',
      claude_skills_folder: '', registry_search: false, auto_download: false,
    },
  },
  'session-manager': local('session-manager', ['state']),
  'llm-router': local('llm-router', ['state']),
  'context-manager': {
    worker: 'package://context-manager', version: '1.4.2', start_after: ['llm-router'],
  },
  'approval-gate': local('approval-gate', ['state', 'session-manager']),
  harness: local('harness', [
    'state', 'queue', 'cron', 'iii-directory', 'session-manager',
    'llm-router', 'context-manager', 'approval-gate',
  ]),
  'acp-client': local('acp-client', ['harness'], {
    auto_detect: false, login_shell_path: false, iii_cli: false, protocol_v2: false,
    agents: { reed: agent('reed', 'Reed', reply), finch: agent('finch', 'Finch', answer) },
  }),
  ade: {
    ...local('ade', ['acp-client'], {
      http_host: '127.0.0.1', http_port: 27631, http_port_up_to: 27631,
    }),
    environment: { III_CONSOLE_ONBOARDING_AUTO_OPEN: 'false', III_TELEMETRY_ENABLED: 'false' },
  },
}
writeFileSync(join(dir, 'worker-compose.yaml'), JSON.stringify({
  namespace: 'default', startup_timeout: '180s', stop_timeout: '10s',
  engine: { url: engine }, containers,
}))

async function call(id, input = {}) {
  const { stdout } = await exec(cli, ['call', '--engine', engine, id, '--json', JSON.stringify(input)],
    { cwd: dir, env, timeout: 15_000 })
  return JSON.parse(stdout)
}

async function ready(stack) {
  await expect.poll(async () => {
    if (stack.exitCode !== null) throw new Error('Compose stopped')
    try {
      const list = await call('harness::harnesses::list')
      if (!list.switch_when?.includes('next_message')) return false
      for (const id of [source, target]) {
        const agent = list.harnesses.find(h => h.id === id)
        if (agent?.state !== 'ready' || !agent.capabilities.switch_to ||
          !agent.capabilities.switch_from || agent.follows_chat_mode) return false
        const { models } = await call('harness::harnesses::models', { harness: id })
        if (!models.some(m => m.provider === id && m.id === 'fake-smart')) return false
      }
      return (await fetch(consoleUrl)).ok
    } catch { return false }
  }, { timeout: 210_000, intervals: [1000, 2000] }).toBe(true)
}

async function create(title) {
  const { session_id } = await call('session::create', {
    title, kind: 'user', harness: source, metadata: { model: source + '::fake-smart' },
  })
  assert.ok(session_id)
  const { settings } = await call('approval::set-mode', { session_id, mode: 'manual' })
  assert.equal(settings.mode, 'manual')
  return session_id
}

const meta = async session_id => (await call('session::get', { session_id })).meta
const gate = session_id => call('approval::confirmed-move', { session_id, to: target })
const desktop = { width: 1800, height: 1000 }
const row = (chat, state) => chat.locator('[data-handover="' + state + '"]')
const button = (where, name) => where.getByRole('button', { name, exact: true })
const disclosure = line => line.locator('button[aria-controls]').first()

async function capture(page, line, state) {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      await expect(line).toBeVisible()
      if (state === 'opened' || state === 'done') {
        const toggle = disclosure(line)
        const expanded = String(state === 'opened')
        if (await toggle.getAttribute('aria-expanded') !== expanded) await toggle.click()
        await expect(toggle).toHaveAttribute('aria-expanded', expanded)
        if (state === 'opened') await expect(line).toContainText('Finch got')
      }
      if (state === 'agree') await expect(button(line, 'Agree')).toBeVisible()
      if (state === 'pending') await expect(button(line, 'Agree')).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready.then(() => true))
      await line.scrollIntoViewIfNeeded()
      await expect(line).toBeInViewport({ ratio: 0.98 })
      await page.screenshot({ path: join(pictures, [state, colorScheme, width].join('-') + '.png'),
        animations: 'disabled' })
    }
  }
  await page.setViewportSize(desktop)
}

async function send(chat, text) {
  const composer = chat.getByLabel('message composer', { exact: true })
  await composer.pressSequentially(text)
  await expect(composer).toHaveText(text)
  await button(chat, 'send message').click()
  await expect(chat.locator('[data-message-role="user"]').filter({ hasText: text })).toHaveCount(1)
}

const assistant = (chat, text) => chat.locator('[data-message-role="assistant"]').filter({ hasText: text })

async function pick(page, chat, id) {
  await chat.locator('[data-model-picker-trigger="' + source + '"]:visible').click()
  await page.locator('[data-model-picker-sidebar] button[aria-label^="Finch"]:visible').click()
  await page.locator('[data-model-option="' + target + '::fake-smart"]:visible').click()
  const line = row(chat, 'pending')
  await expect(line).toContainText('Handover pending')
  await expect(line).toContainText('Reed')
  await expect(line).toContainText('Finch')
  await expect(button(line, 'Stay with Reed')).toBeEnabled()
  await expect.poll(async () => (await meta(id)).metadata?.pending_handover?.harness).toBe(target)
  const stored = await meta(id)
  assert.equal(stored.harness, source)
  const choice = stored.metadata.pending_handover
  assert.equal(choice.model, target + '::fake-smart')
  const question = choice.needs_yes
  assert.ok(question?.id && question.sentence)
  assert.equal(question.mode, 'manual')
  await expect(line).toContainText(question.sentence)
  await expect(button(line, 'Agree')).toBeEnabled()
  assert.deepEqual(await gate(id), {})
  return { line, question }
}

async function handover(page, id, failure) {
  const chat = page.locator('[data-chat-session-id="' + id + '"]')
  const entry = page.locator('[data-conversation-id="' + id + '"]')
  await entry.press('Enter')
  await expect(entry).toHaveAttribute('aria-current', 'page')
  await expect(chat).toHaveAttribute('data-chat-session-hydrated', 'true')
  const sent = failure ? 'Save the sketch for tomorrow.' : first
  const count = prompts('reed').length
  await send(chat, sent)
  await expect(assistant(chat, reply)).toBeVisible()
  await expect(button(chat, 'send message')).toBeVisible()
  assert.equal(prompts('reed').length, count + 1)
  assert.ok(prompts('reed').at(-1).includes(sent))
  console.log('Reed received and answered the message')

  if (!failure) {
    const { line } = await pick(page, chat, id)
    await button(line, 'Stay with Reed').click()
    await expect(line).toHaveCount(0)
    await expect.poll(async () => (await meta(id)).metadata?.pending_handover).toBeUndefined()
    assert.equal((await meta(id)).harness, source)
    assert.equal(prompts('finch').length, 0)
    console.log('Stay with Reed removed the pick')
  }

  // A move to an agent that asks less is confirmed by the gate, like a looser mode.
  const { line, question } = await pick(page, chat, id)
  if (!failure) await capture(page, line, 'agree')
  await sleep(800)
  await button(line, 'Agree').click()
  await expect.poll(() => gate(id)).toMatchObject({
    question_id: question.id, sentence: question.sentence, mode: question.mode,
  })
  const receipt = await gate(id)
  assert.ok(receipt.confirmed_at > 0 && receipt.until > Date.now())
  await expect(button(line, 'Agree')).toHaveCount(0)
  await expect(button(line, 'Stay with Reed')).toBeEnabled()
  assert.equal((await meta(id)).metadata.pending_handover.harness, target)
  if (!failure) await capture(page, line, 'pending')
  console.log('The gate recorded the displayed question and the chat is still pending')

  const before = frames('finch', 'initialize').length
  if (failure) script('finch', { answers: { initialize: { exit: 17 } } })
  await send(chat, failure ? 'Continue the sketch.' : next)
  const result = row(chat, failure ? 'failed' : 'done')
  await expect(result).toContainText(failure ? 'Handover failed' : 'Handed over')
  await expect(result).toContainText('Finch')
  await expect(result).toContainText('Reed')
  await expect(line).toHaveCount(0)
  assert.equal((await meta(id)).harness, target)
  assert.deepEqual(await gate(id), {})
  assert.equal(prompts('reed').length, count + 1)
  if (failure) {
    assert.ok(frames('finch', 'initialize').length > before)
    assert.equal(prompts('finch').length, 1)
    await expect(result).toContainText('The chat went to Finch.')
    await capture(page, result, 'failed')
    console.log('Finch exited at startup and the transcript recorded the failure')
    return
  }

  await expect(assistant(chat, answer)).toBeVisible()
  const received = prompts('finch')
  assert.equal(received.length, 1)
  assert.ok(received[0].includes(first) && received[0].includes(reply) && received[0].includes(next))
  await capture(page, result, 'done')
  await disclosure(result).click()
  await expect(disclosure(result)).toHaveAttribute('aria-expanded', 'true')
  await expect(result).toContainText('Finch got')
  await capture(page, result, 'opened')
  await page.reload()
  // The console opens with a new chat.
  await entry.press('Enter')
  await expect(chat).toHaveAttribute('data-chat-session-hydrated', 'true')
  await expect(result).toContainText('Handed over')
  await expect(result).toContainText('Finch')
  await expect(chat.locator('[data-model-picker-trigger="' + target + '"]:visible')).toBeVisible()
  await expect(assistant(chat, answer)).toBeVisible()
  await expect(line).toHaveCount(0)
  assert.equal((await meta(id)).harness, target)
  assert.equal(prompts('finch').length, 1)
  console.log('Finch received the history once and the move survived reload')
}

const log = join(dir, 'compose.log')
const out = openSync(log, 'a')
// Compose starts the file's engine only when III_URL doesn't select an existing one.
const stack = spawn(cli, ['compose', '--up', '-f', 'worker-compose.yaml'],
  { cwd: dir, env: { ...env, III_URL: '' }, stdio: ['ignore', out, out] })
let browser
let page
try {
  await ready(stack)
  console.log('The console and both scripted agents are ready')
  const success = await create('Lighthouse colours')
  const failure = await create('Sketch for tomorrow')
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: desktop, reducedMotion: 'reduce' })
  page.setDefaultTimeout(30_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  await page.goto(consoleUrl)
  await expect(page.locator('[data-chat-session-id]')).toHaveCount(1)
  await handover(page, success, false)
  await handover(page, failure, true)
  assert.deepEqual(errors, [])
  assert.equal(readdirSync(pictures).length, 20)
} catch (error) {
  console.error('Chat handover failed', error.stack)
  console.error(readFileSync(log, 'utf8').split('\n').slice(-120).join('\n'))
  await page?.screenshot({ path: join(pictures, 'where-it-stopped.png') }).catch(() => {})
  process.exitCode = 1
} finally {
  await browser?.close()
  if (stack.exitCode === null) {
    const exited = once(stack, 'exit')
    stack.kill('SIGINT')
    await exited
  }
}
