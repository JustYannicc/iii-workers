import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string

test.use({ scenario: 'streamed-text', actionTimeout: 10_000, viewport: { width: 1440, height: 900 } })
test.setTimeout(120_000)

test('the machine in a chat’s side panel', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const log = openSync(`${PICS}/system-load.log`, 'a')
  const worker = spawn(process.env.SYSTEM_BIN as string, ['--url', stack.ready.engine_url], { stdio: ['ignore', log, log] })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    await page.addInitScript(() => localStorage.setItem('iii-context-shown', '["system-machine"]'))
    await openSession(page, stack)
    const completed = stack.waitForTurnCompleted()
    await stack.send()
    await completed
    const pane = page.locator('[data-context-pane-button]')
    await expect(pane).toHaveCount(1)
    if ((await pane.getAttribute('aria-label')) === 'Show context pane') await pane.dispatchEvent('click')
    await expect(pane).toHaveAttribute('aria-expanded', 'true')
    const machine = page.locator('section[aria-label="Machine"]')
    await expect(machine).toContainText(/Processor\d+%/, { timeout: 15_000 })
    await expect(machine).toContainText(/Memory.* of /)
    await expect(machine).toContainText(/Disk.* left/)
    await machine.scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${PICS}/load-light.png` })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${PICS}/load-dark.png` })
    const before = await machine.textContent()
    await expect.poll(() => machine.textContent(), { timeout: 15_000 }).not.toBe(before)
    worker.kill('SIGTERM')
    await expect(machine).toHaveCount(0, { timeout: 10_000 })
    expect(errors).toEqual([])
  } catch (error) {
    await page.screenshot({ path: `${PICS}/load-failed.png` }).catch(() => undefined)
    throw error
  } finally {
    worker.kill('SIGTERM')
  }
})
