import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, openSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const SMALL = process.env.TRY_SMALL as string // a volume of its own, 1 GB
const SYSTEM = process.env.TRY_SYSTEM as string

test.use({ scenario: 'streamed-text', actionTimeout: 10_000 })
test.setTimeout(150_000)

/** Leaves `left` MB of the small volume. */
function fill(left: number) {
  const { bavail, bsize } = statfsSync(SMALL)
  const free = Math.floor((bavail * bsize) / 1e6)
  writeFileSync(path.join(SMALL, 'made-up.bin'), Buffer.alloc((free - left) * 1_000_000, 1))
}

test('a full disk is told once, hidden, over, and told again', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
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
  let worker = start()
  try {
    await page.goto(stack.consoleUrl)
    await expect(page.locator('[data-chat-session-id]')).toHaveCount(1)
    const icon = page.getByRole('button', { name: 'The disk is almost full' })
    await page.waitForTimeout(3_000)
    await expect(icon).toHaveCount(0)
    fill(20)
    await expect(icon).toBeVisible({ timeout: 10_000 })
    console.log('TRY', JSON.stringify(await stack.invoke('system::trouble', {})))
    await icon.click()
    await expect(page.getByText(/20 MB left on .*small/)).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${PICS}/light.png` })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${PICS}/dark.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    if (!(await page.getByText(/MB left on/).isVisible())) await icon.click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${PICS}/phone.png` })
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.waitForTimeout(400)
    if (!(await page.getByText(/MB left on/).isVisible())) await icon.click()
    await page.getByRole('button', { name: /Hide until/ }).click()
    await expect(icon).toHaveCount(0)
    // Over, and full again: another trouble.
    rmSync(path.join(SMALL, 'made-up.bin'))
    await expect
      .poll(async () => ((await stack.invoke('system::trouble', {})) as { troubles: unknown[] }).troubles.length)
      .toBe(0)
    fill(20)
    await expect(icon).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText(/MB left on/)).toHaveCount(0)
    // The worker stops: nobody could say that it is over.
    worker.kill('SIGTERM')
    await expect(icon).toHaveCount(0, { timeout: 10_000 })
    worker = start()
    await expect(icon).toBeVisible({ timeout: 15_000 })
    expect(errors).toEqual([])
  } finally {
    worker.kill('SIGTERM')
    rmSync(path.join(SMALL, 'made-up.bin'), { force: true })
  }
})
