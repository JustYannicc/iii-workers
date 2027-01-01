import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, openSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const SMALL = process.env.TRY_SMALL as string // a volume of its own, 1 GB
const SYSTEM = process.env.TRY_SYSTEM as string
const FILLER = path.join(SMALL, 'made-up.bin')

test.use({ scenario: 'streamed-text', actionTimeout: 10_000 })
test.setTimeout(150_000)

/** Leaves `left` MB of the small volume. */
function fill(left: number) {
  const { bavail, bsize } = statfsSync(SMALL)
  const free = Math.floor((bavail * bsize) / 1e6)
  writeFileSync(FILLER, Buffer.alloc((free - left) * 1_000_000, 1))
}

/** The worker with its home on the small volume, and the console without a trouble. */
async function begin(page: Page, stack: HarnessStack) {
  mkdirSync(PICS, { recursive: true })
  rmSync(FILLER, { force: true })
  const home = path.join(SMALL, 'home')
  mkdirSync(home, { recursive: true })
  const config = path.join(home, 'system.yaml')
  writeFileSync(config, 'idle_interval_ms: 1000\n')
  const log = openSync(path.join(PICS, 'system.log'), 'a')
  const start = (): ChildProcess =>
    spawn(SYSTEM, ['--config', config, '--url', stack.ready.engine_url], {
      cwd: home, env: { ...process.env, HOME: home, TMPDIR: home }, stdio: ['ignore', log, log],
    })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const worker = start()
  await page.goto(stack.consoleUrl)
  await expect(page.locator('[data-chat-session-id]')).toHaveCount(1)
  const icon = page.getByRole('button', { name: 'The disk is almost full' })
  const text = page.getByText(/2[01] MB left on .*small/)
  const troubles = async () => ((await stack.invoke('system::trouble', {})) as { troubles: unknown[] }).troubles.length
  await expect.poll(async () => troubles().catch(() => -1), { timeout: 10_000 }).toBe(0)
  await expect(icon).toHaveCount(0)
  return { worker, start, icon, text, troubles, errors }
}

test('a full disk shows, in light, dark and on a phone', async ({ page, stack }) => {
  const { worker, icon, text, errors } = await begin(page, stack)
  try {
    fill(20)
    await expect(icon).toBeVisible({ timeout: 10_000 })
    await icon.click()
    await expect(text).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${PICS}/light.png` })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${PICS}/dark.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(600)
    if (!(await text.isVisible())) await icon.click()
    await expect(text).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${PICS}/phone.png` })
    expect(errors).toEqual([])
  } finally {
    worker.kill('SIGTERM')
  }
})

test('hidden until it is over, and told again the next time', async ({ page, stack }) => {
  const { worker, icon, text, troubles, errors } = await begin(page, stack)
  try {
    fill(20)
    await expect(icon).toBeVisible({ timeout: 10_000 })
    await icon.click()
    await page.getByRole('button', { name: /Hide until/ }).click()
    await expect(icon).toHaveCount(0)
    rmSync(FILLER)
    await expect.poll(troubles, { timeout: 10_000 }).toBe(0)
    fill(20)
    await expect(icon).toBeVisible({ timeout: 10_000 })
    await expect(text).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    worker.kill('SIGTERM')
  }
})

test('goes with the worker and is back with it', async ({ page, stack }) => {
  const { worker, start, icon, errors } = await begin(page, stack)
  let next: ChildProcess | undefined
  try {
    fill(20)
    await expect(icon).toBeVisible({ timeout: 10_000 })
    worker.kill('SIGTERM')
    await expect(icon).toHaveCount(0, { timeout: 10_000 })
    next = start()
    await expect(icon).toBeVisible({ timeout: 15_000 })
    expect(errors).toEqual([])
  } finally {
    worker.kill('SIGTERM')
    next?.kill('SIGTERM')
  }
})

test('not shown again on this device, until Settings brings it back', async ({ page, stack }) => {
  const { worker, icon, text, troubles, errors } = await begin(page, stack)
  try {
    fill(20)
    await expect(icon).toBeVisible({ timeout: 10_000 })
    await icon.click()
    await page.getByRole('button', { name: /show again on this device/ }).click()
    await expect(icon).toHaveCount(0)
    // A new shortage, and a reload, stay quiet.
    rmSync(FILLER)
    await expect.poll(troubles, { timeout: 10_000 }).toBe(0)
    fill(20)
    await expect.poll(troubles, { timeout: 10_000 }).toBe(1)
    await page.reload()
    await expect(page.locator('[data-chat-session-id]')).toHaveCount(1)
    await page.waitForTimeout(4_000)
    await expect(icon).toHaveCount(0)
    await page.evaluate(() => {
      window.location.hash = '#/configuration'
    })
    const warning = page.getByRole('switch', { name: 'A disk is almost full' })
    await expect(warning).not.toBeChecked()
    await warning.scrollIntoViewIfNeeded()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${PICS}/settings.png` })
    await warning.click()
    await expect(warning).toBeChecked()
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await expect(icon).toBeVisible({ timeout: 10_000 })
    await icon.click()
    await expect(text).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    worker.kill('SIGTERM')
  }
})
