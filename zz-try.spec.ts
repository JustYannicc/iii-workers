import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack, test } from './harness-stack'

const PICS = process.env.TRY_PICS as string
const SIDE = process.env.TRY_SIDE as string
type Value = Record<string, unknown>

test.use({ scenario: 'streamed-text', actionTimeout: 15_000 })
test.setTimeout(240_000)

/** Opens the State worker's settings and returns what reads and writes its entry. */
async function open(page: Page, stack: HarnessStack) {
  mkdirSync(PICS, { recursive: true })
  const { configurations } = (await stack.invoke('configuration::list', {})) as {
    configurations: { id: string; metadata?: { ui_form?: string } }[]
  }
  const id = configurations.find((c) => c.metadata?.ui_form === 'state' || /(^|-)state$/.test(c.id))?.id
  if (!id) throw new Error(`no State entry in ${JSON.stringify(configurations.map((c) => c.id))}`)
  const read = async () => ((await stack.invoke('configuration::get', { id, raw: true })) as { value: Value }).value
  /** What an agent or a terminal does. */
  const elsewhere = async (patch: Value) => {
    await stack.invoke('configuration::set', { id, value: { ...(await read()), ...patch } })
  }
  await elsewhere({ max_value_bytes: 1000, save_interval_ms: 2000 })
  await page.goto(`${stack.consoleUrl}/#/configuration/workers/${id}`)
  const field = (name: string) => page.locator(`[data-field="${name}"] input`)
  await expect(field('max_value_bytes')).toHaveValue('1000', { timeout: 30_000 })
  const shot = (name: string) => page.screenshot({ path: `${PICS}/${SIDE}-${name}.png` })
  return { read, elsewhere, field, shot, save: page.getByRole('button', { name: 'Save changes' }) }
}

test('another setting changed elsewhere', async ({ page, stack }) => {
  const { read, elsewhere, field, shot, save } = await open(page, stack)
  await field('max_value_bytes').fill('5000')
  await elsewhere({ save_interval_ms: 9000 })
  await page.waitForTimeout(1_500)
  await shot('other-setting')
  await save.click()
  await expect(save).toBeHidden()
  const value = await read()
  console.log('TRY', SIDE, JSON.stringify(value))
  expect(value.max_value_bytes).toBe(5000)
  expect(value.save_interval_ms).toBe(SIDE === 'before' ? 2000 : 9000)
  await page.waitForTimeout(3_000)
  expect((await read()).save_interval_ms).toBe(SIDE === 'before' ? 2000 : 9000)
})

test('the same setting changed elsewhere', async ({ page, stack }) => {
  const { read, elsewhere, field, shot, save } = await open(page, stack)
  await field('max_value_bytes').fill('5000')
  await elsewhere({ max_value_bytes: 7000 })
  await page.waitForTimeout(1_500)
  await shot('same-setting')
  if (SIDE === 'before') {
    await save.click()
    await expect(save).toBeHidden()
    expect((await read()).max_value_bytes).toBe(5000)
    return
  }
  const notice = page.getByRole('region', { name: 'Settings changed elsewhere' })
  await expect(notice).toContainText('5000')
  await expect(notice).toContainText('7000')
  await expect(save).toBeDisabled()
  expect((await read()).max_value_bytes).toBe(7000)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(500)
  await shot('same-setting-dark')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(700)
  await shot('same-setting-phone')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Keep your value for max_value_bytes' }).focus()
  await page.keyboard.press('Enter')
  await expect(notice).toBeHidden()
  await expect(save).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(save).toBeHidden()
  expect((await read()).max_value_bytes).toBe(5000)
})

test('the saved value is taken', async ({ page, stack }) => {
  test.skip(SIDE === 'before', 'there is no choice before')
  const { read, elsewhere, field, shot, save } = await open(page, stack)
  await field('max_value_bytes').fill('5000')
  await elsewhere({ max_value_bytes: 7000 })
  await page.getByRole('button', { name: 'Use the saved value for max_value_bytes' }).click()
  await expect(field('max_value_bytes')).toHaveValue('7000')
  await expect(save).toBeHidden()
  expect((await read()).max_value_bytes).toBe(7000)
  await shot('saved-value-taken')
})
