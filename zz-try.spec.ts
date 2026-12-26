import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(180_000)

const PICS = process.env.TRY_PICS as string
const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** The worker, and a few made-up days that begin now: a chat's messages can't be older than the chat. */
async function start(stack: HarnessStack, name: string) {
  mkdirSync(PICS, { recursive: true })
  const log = openSync(path.join(PICS, `${name}-worker.log`), 'a')
  const worker = spawn('node', [path.join(process.env.TRY_REPO as string, 'wrapped/dist/bundle/index.mjs')], {
    env: { ...process.env, III_URL: stack.ready.engine_url },
    stdio: ['ignore', log, log],
  })
  const now = Date.now()
  const models = [['anthropic', 'claude-opus-5-6'], ['openai-codex', 'gpt-6-astra'], ['anthropic', 'claude-opus-5-6'], ['anthropic', 'a-model-nobody-knows']]
  const chat = async (n: number) => {
    const { session_id } = (await stack.invoke('session::create', { title: `Made-up chat ${n}` })) as { session_id: string }
    const day = now + (n % 4) * 24 * HOUR + (n % 7) * 11 * MINUTE
    const [provider, model] = models[n % models.length] as [string, string]
    for (let turn = 0; turn < 5; turn += 1) {
      const at = day + turn * (25 + n) * MINUTE
      await stack.invoke('session::append', { session_id, entry_id: `e_idem_msg-made-up-${n}-${turn}`, message: { role: 'user', timestamp: at, content: [{ type: 'text', text: 'A sentence nobody may find in the report' }] } })
      await stack.invoke('session::append', { session_id, message: { role: 'assistant', stop_reason: 'end', provider, model, timestamp: at + 20 * MINUTE, usage: { input: 10, output: 10, cost_usd: 0.6 }, content: [{ type: 'text', text: 'An answer nobody may find in the report' }] } })
    }
  }
  await Promise.all(Array.from({ length: 24 }, (_, n) => chat(n)))
  let answer: Record<string, any> | undefined
  for (let n = 0; n < 20 && !answer; n += 1) {
    answer = (await stack.invoke('wrapped::report', { time_zone: 'Europe/Zurich' }).catch(() => undefined)) as typeof answer
    if (!answer) await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return { answer, stop: () => worker.kill() }
}

async function openWrapped(page: Page, stack: HarnessStack) {
  await openSession(page, stack)
  await page.keyboard.press('ControlOrMeta+k')
  const dialog = page.getByRole('dialog', { name: 'Command palette' })
  await dialog.getByRole('textbox').fill('>Open Wrapped')
  await dialog.getByRole('button', { name: /^Open Wrapped/ }).click()
  await expect(page.getByRole('heading', { name: 'Your year in iii.' })).toBeVisible()
}

test('the whole story in a running console', async ({ page, stack }) => {
  const { answer, stop } = await start(stack, 'story')
  try {
    say('report', answer)
    expect(answer?.report.prompts).toBe(120)
    expect(answer?.unread_chats).toBe(0)
    const text = JSON.stringify(answer)
    expect(text).not.toContain('nobody may find')
    expect(text).not.toContain('nobody-knows')
    page.on('pageerror', (error) => say('PAGE ERROR', error.message))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openWrapped(page, stack)
    await page.screenshot({ path: `${PICS}/00-open.png` })
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    const canvas = page.locator('[data-iii-ui="wrapped"] .hz-canvas')
    const seen: string[] = []
    for (let n = 1; n < 14; n += 1) {
      await page.waitForTimeout(450)
      const slide = (await canvas.getAttribute('data-slide')) as string
      seen.push(slide)
      await page.screenshot({ path: `${PICS}/${String(n).padStart(2, '0')}-${slide}.png` })
      if (slide === 'finale') break
      await page.keyboard.press('ArrowRight')
    }
    say('slides', seen)
    expect(seen.at(-1)).toBe('finale')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Save' }).click()
    const card = await download
    say('saved', card.suggestedFilename())
    await card.saveAs(`${PICS}/card.png`)
    expect(card.suggestedFilename()).toMatch(/^iii-wrapped-\d{4}\.png$/)
  } finally {
    stop()
  }
})

test('keys, and a pane beside a chat', async ({ page, stack }) => {
  const { stop } = await start(stack, 'keys')
  try {
    await openWrapped(page, stack)
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    const canvas = page.locator('[data-iii-ui="wrapped"] .hz-canvas')
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()
    await page.keyboard.press('Space')
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
    await page.keyboard.press('ArrowRight')
    const second = await canvas.getAttribute('data-slide')
    expect(second).not.toBe('start')
    await page.keyboard.press('ArrowLeft')
    await expect(canvas).toHaveAttribute('data-slide', 'start')
    await page.waitForTimeout(1_200)
    await page.screenshot({ path: `${PICS}/20-moving.png` })
    // What is typed into a chat is the chat's.
    const composer = page.locator('[data-chat-session-id] [contenteditable="true"], [data-chat-session-id] textarea').first()
    if (await composer.isVisible().catch(() => false)) {
      await composer.click()
      await page.keyboard.type('a b')
      await expect(canvas).toHaveAttribute('data-slide', 'start')
      say('beside a chat')
      await page.screenshot({ path: `${PICS}/21-beside.png` })
      await canvas.click({ position: { x: 20, y: 20 } })
    } else say('no chat beside it')
    await page.setViewportSize({ width: 390, height: 800 })
    await page.waitForTimeout(1_500)
    await page.screenshot({ path: `${PICS}/22-phone.png` })
    await page.setViewportSize({ width: 1440, height: 900 })
    await canvas.click({ position: { x: 20, y: 20 } })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('heading', { name: 'Your year in iii.' })).toBeVisible()
  } finally {
    stop()
  }
})
