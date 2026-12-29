import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('the open file goes into the message', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('docs/plan.md', '# The plan\n')
  put('beds/a/config.json', '{ "bed": "a" }\n')
  put('beds/.env', 'SECRET=never-to-be-seen\n')
  const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  mkdirSync(path.join(shop, 'shots'), { recursive: true })
  writeFileSync(path.join(shop, 'shots/pear.png'), Buffer.from(PIXEL, 'base64'))
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, stdio: ['ignore', log, log] })
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
    }
    await page.screenshot({ path: `${PICS}/${name.replace(/\W+/g, '-').slice(0, 50)}.png` }).catch(() => undefined)
  }
  try {
    const session_id = stack.ready.session.id
    const call = async (id: string, payload: Record<string, unknown>) => {
      try { return (await stack.invoke(id, payload)) as Record<string, unknown> } catch (error) { return { error: String((error as Error).message ?? error) } }
    }
    for (let i = 0; i < 40; i++) {
      const got = await call('shell::exec', { command: 'pwd', args: [], cwd: shop })
      if (got.exit_code === 0) break
      if (i === 39) say('the shell never answered', got)
      await page.waitForTimeout(1_000)
    }
    await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } })
    const text = 'See [the bed](beds/a/config.json), [the pear](shots/pear.png) and [the secrets](beds/.env).'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const said = async () => JSON.stringify(await call('session::messages', { session_id })).split('"role":"user"').length - 1
    const before = await said()
    const add = page.getByRole('button', { name: 'Add to message' })
    const chips = page.locator('[data-attachment-chip="composer"]')
    const note = page.locator('.shui-editor-toast')
    await step('1 a file from the editor', async () => {
      await link('the bed').click()
      await expect(page.getByText('"bed": "a"').first()).toBeVisible({ timeout: 30_000 })
      await expect(chips).toHaveCount(0)
      await add.click()
      await expect(chips).toHaveCount(1)
      await expect(chips.first()).toContainText('beds/a/config.json')
      await expect(note).toContainText('Added beds/a/config.json to the message.')
      await page.screenshot({ path: `${PICS}/1-chip.png` })
    })
    await step('2 with unsaved changes it says so', async () => {
      await page.getByText('"bed": "a"').first().click()
      await page.keyboard.type(' ')
      await add.click()
      await expect(note).toContainText('with what is not saved')
      await expect(chips).toHaveCount(2)
    })
    await step('3 a protected file stays out', async () => {
      await link('the secrets').click()
      await expect(page.getByText('Protected file').first()).toBeVisible({ timeout: 30_000 })
      await add.click()
      await expect(note).toContainText('was not added')
      say('note', await note.textContent())
      await expect(chips).toHaveCount(2)
    })
    await step('4 a picture opened from the chat', async () => {
      await link('the pear').click()
      const viewer = page.locator('[data-image-viewer-root]')
      await expect(viewer.locator('img')).toBeVisible({ timeout: 30_000 })
      await viewer.getByRole('button', { name: 'Add to message' }).click()
      await expect(viewer.getByText('Added to the message').first()).toBeVisible()
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/4-viewer.png` })
      await page.keyboard.press('Escape')
      await expect(chips).toHaveCount(3)
      await expect(chips.last()).toContainText('Image #1')
      await expect(chips.last().locator('[title="shots/pear.png"]').first()).toBeAttached()
    })
    await step('5 the same picture from its tab', async () => {
      await link('the pear').click()
      await page.locator('[data-image-viewer-root]').getByRole('button', { name: 'Show in IDE' }).click()
      await expect(page.locator('.shui-image-wrap img').first()).toBeVisible({ timeout: 30_000 })
      await add.click()
      await expect(note).toContainText('as it is on the disk now')
      await expect(chips).toHaveCount(4)
    })
    await step('6 nothing was sent', async () => {
      const users = await said()
      say('messages of the person', users)
      expect(users).toBe(before)
      await expect(page.locator('[data-user-attachments]')).toHaveCount(0)
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
