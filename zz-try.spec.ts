import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', actionTimeout: 15_000 })
test.setTimeout(180_000)
const PICS = process.env.TRY_PICS as string
const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const YEAR = new Date().getUTCFullYear()
const OPUS = ['anthropic', 'claude-opus-5-6'], SONNET = ['anthropic', 'claude-sonnet-5-6'], ASTRA = ['openai-codex', 'gpt-6-astra'], FLASH = ['google', 'gemini-3.8-flash']

/** The worker, and an invented year with something for every slide. */
async function start(stack: HarnessStack, name: string) {
  mkdirSync(PICS, { recursive: true })
  const log = openSync(path.join(PICS, `${name}-worker.log`), 'a')
  const worker = spawn('node', [path.join(process.env.TRY_REPO as string, 'wrapped/dist/bundle/index.mjs')], { env: { ...process.env, III_URL: stack.ready.engine_url }, stdio: ['ignore', log, log] })
  const answer = (at: number, [provider, model]: string[], cost_usd: number) => ({ role: 'assistant', stop_reason: 'end', provider, model, timestamp: at, usage: { input: 10, output: 10, cost_usd }, content: [{ type: 'text', text: 'made up' }] })
  const chat = async (key: string, title: string, turns: { at: number; until: number; model: string[]; usd: number }[], children: { at: number; until: number; model: string[] }[] = []) => {
    const { session_id } = (await stack.invoke('session::create', { title })) as { session_id: string }
    for (const [n, turn] of turns.entries()) {
      await stack.invoke('session::append', { session_id, entry_id: `e_idem_msg-${key}-${n}`, message: { role: 'user', timestamp: turn.at, content: [{ type: 'text', text: 'made up' }] } })
      await stack.invoke('session::append', { session_id, message: answer(turn.until, turn.model, turn.usd) })
    }
    await Promise.all(children.map(async (child) => {
      const made = (await stack.invoke('session::create', { title: 'A part of it', metadata: { parent_session_id: session_id } })) as { session_id: string }
      await stack.invoke('session::append-many', { session_id: made.session_id, messages: [{ role: 'user', timestamp: child.at, content: [{ type: 'text', text: 'made up' }] }, answer(child.until, child.model, 0.2)] })
    }))
  }
  const jobs: Promise<void>[] = []
  for (let month = 1; month < 12; month += 1)
    for (let n = 0; n < 11; n += 1) {
      const day = Date.UTC(YEAR, month, 2 + n * 2, 9 + (n % 5))
      const model = month < 5 ? (n % 4 ? OPUS : ASTRA) : month < 9 ? (n % 3 ? ASTRA : FLASH) : n % 3 ? OPUS : SONNET
      const turns = Array.from({ length: 2 + Math.floor(month / 3) }, (_, t) => ({ at: day + t * 50 * MINUTE, until: day + (t * 50 + 30) * MINUTE, model, usd: 0.7 }))
      const children = month > 6 ? [{ at: day + 60 * MINUTE, until: day + 100 * MINUTE, model: model === OPUS ? ASTRA : OPUS }] : []
      jobs.push(chat(`${month}-${n}`, 'Move the shop to the new checkout', turns, children))
    }
  const long = Date.UTC(YEAR, 9, 5, 9)
  jobs.push(chat('long', 'Rebuild the search page', Array.from({ length: 48 }, (_, n) => ({ at: long + Math.floor(n / 6) * 24 * HOUR + (n % 6) * HOUR, until: long + Math.floor(n / 6) * 24 * HOUR + (n % 6) * HOUR + 40 * MINUTE, model: ASTRA, usd: 0.5 }))))
  const evening = Date.UTC(YEAR, 10, 23, 21)
  for (let n = 0; n < 11; n += 1) jobs.push(chat(`night-${n}`, 'Port the tests', [{ at: evening + n * MINUTE, until: evening + 160 * MINUTE, model: OPUS, usd: 2 }]))
  jobs.push(chat('morning', 'Read what they did', [{ at: evening + 11 * HOUR, until: evening + 11 * HOUR + 9 * MINUTE, model: OPUS, usd: 0.2 }]))
  await Promise.all(jobs)
  let report: Record<string, any> | undefined
  for (let n = 0; n < 20 && !report; n += 1) {
    report = ((await stack.invoke('wrapped::report', { time_zone: 'Europe/Zurich' }).catch(() => undefined)) as any)?.report
    if (!report) await new Promise((resolve) => setTimeout(resolve, 300))
  }
  say(name, 'parts', Object.keys(report ?? {}), 'prompts', report?.prompts)
  return { stop: () => worker.kill() }
}

async function open(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  const dialog = page.getByRole('dialog', { name: 'Command palette' })
  await dialog.getByRole('textbox').fill('>Open Wrapped')
  await dialog.getByRole('button', { name: /^Open Wrapped/ }).click()
  await expect(page.getByRole('heading', { name: 'Your year in iii.' })).toBeVisible()
}

/** What lies over the sentence above it, over the buttons below it, or outside the pane. */
const overlaps = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector('.wr-pane')?.getBoundingClientRect()
    const slide = document.querySelector('.hz-beat > .hz-abs')
    if (!pane) return ['no pane']
    if (!slide || slide.children.length !== 2) return []
    const top = slide.children[0]!.getBoundingClientRect().bottom
    const end = document.querySelector('.hz-transport')?.getBoundingClientRect().top ?? pane.bottom
    return [...slide.children[1]!.querySelectorAll('*')]
      .filter((e) => !e.closest('svg') || e.tagName === 'svg')
      .map((e) => [e, e.getBoundingClientRect()] as const)
      .filter(([, r]) => r.width && r.height && (r.top < top - 2 || r.bottom > end + 2 || r.right > pane.right + 2 || r.left < pane.left - 2))
      .map(([e, r]) => `${e.tagName}:${(e.textContent ?? '').slice(0, 20)} ${Math.round(r.top - top)} ${Math.round(r.bottom - end)}`)
      .slice(0, 3)
  })

async function everySlide(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${PICS}/${name}-00-open.png` })
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const canvas = page.locator('[data-iii-ui="wrapped"] .hz-canvas')
  const seen: string[] = []
  const bad: Record<string, string[]> = {}
  for (let n = 1; n < 16; n += 1) {
    await page.waitForTimeout(350)
    const slide = (await canvas.getAttribute('data-slide')) as string
    seen.push(slide)
    const found = await overlaps(page)
    if (found.length) bad[slide] = found
    await page.screenshot({ path: `${PICS}/${name}-${String(n).padStart(2, '0')}-${slide}.png` })
    if (slide === 'finale') break
    await page.keyboard.press('ArrowRight')
  }
  const size = await page.locator('.wr-pane').boundingBox()
  say(name, 'pane', size, 'slides', seen, 'overlaps', bad)
  expect(seen).toEqual(['start', 'families', 'mainModel', 'spend', 'handoffs', 'hours', 'promptsPerDay', 'away', 'longestThread', 'workday', 'title', 'finale'])
  expect(bad).toEqual({})
}

for (const [name, width, height] of [['beside', 1440, 900], ['phone', 390, 844]] as const)
  test(`every slide, ${name}`, async ({ page, stack }) => {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    page.on('pageerror', (error) => say(name, 'PAGE ERROR', error.message))
    const seeding = start(stack, name)
    if (name === 'beside') await openSession(page, stack)
    else await page.goto(stack.consoleUrl)
    const { stop } = await seeding
    try {
      await open(page)
      if (name === 'beside') await expect(page.locator('[data-chat-session-id]').first()).toBeVisible()
      await everySlide(page, name)
    } finally {
      await page.screenshot({ path: `${PICS}/${name}-end.png` }).catch(() => undefined)
      stop()
    }
  })
