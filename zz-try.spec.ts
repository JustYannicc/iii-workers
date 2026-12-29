import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('a file added again replaces its older copy', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('beds/a/config.json', '{ "bed": "a" }\n')
  put('beds/b/config.json', '{ "bed": "b" }\n')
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
    const text = 'See [the bed](beds/a/config.json) and [the other](beds/b/config.json).'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const said = async () => JSON.stringify(await call('session::messages', { session_id })).split('"role":"user"').length - 1
    const before = await said()
    const add = page.getByRole('button', { name: 'Add to message' })
    const chips = page.locator('[data-attachment-chip="composer"]')
    const note = page.locator('.shui-editor-toast')
    const box = page.locator('[contenteditable="true"][data-lexical-editor="true"]').first()
    // What a copy of the whole draft carries: the files' content, never their folder.
    await page.evaluate(() => window.addEventListener('copy', (event) => {
      Object.assign(window, { copied: event.clipboardData?.getData('application/x-iii-prompt') ?? '' })
    }))
    const contents = async () => {
      await box.focus()
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Control+c')
      const entry = await page.evaluate(() => (window as unknown as { copied?: string }).copied ?? '')
      await page.keyboard.press('Control+End')
      expect(entry).not.toContain(shop)
      const files = (JSON.parse(entry || '{"attachments":[]}') as { attachments: { name: string; dataUrl?: string }[] }).attachments
      const read = files.map((f) => `${f.name}: ${Buffer.from((f.dataUrl ?? '').split(',')[1] ?? '', 'base64').toString()}`)
      say('in the message', read)
      return read
    }
    let sentence = ''
    await step('1 a file in the middle of a sentence', async () => {
      await box.click()
      await page.keyboard.type('Compare ')
      await link('the bed').click()
      await expect(page.getByText('"bed": "a"').first()).toBeVisible({ timeout: 30_000 })
      await add.click()
      await expect(chips).toHaveCount(1)
      await box.focus()
      await page.keyboard.press('Control+End')
      await page.keyboard.type('with last year')
      sentence = (await box.textContent()) ?? ''
      say('sentence', sentence)
      expect(sentence).toMatch(/Compare .*config\.json.*with last year/)
      expect(await contents()).toEqual(['beds/a/config.json: { "bed": "a" }\n'])
    })
    await step('2 the very same again', async () => {
      await add.click()
      await page.waitForTimeout(500)
      await expect(chips).toHaveCount(1)
      expect(await box.textContent()).toBe(sentence)
    })
    await step('3 changed and added again', async () => {
      await page.getByText('"bed": "a"').first().click()
      await page.keyboard.press('Control+Home')
      await page.keyboard.type('NEW ')
      await add.click()
      await expect(note).toContainText('with what is not saved')
      await expect(chips).toHaveCount(1)
      expect(await box.textContent()).toBe(sentence)
      expect(await contents()).toEqual(['beds/a/config.json: NEW { "bed": "a" }\n'])
      await page.screenshot({ path: `${PICS}/3-replaced.png` })
    })
    await step('4 undo brings the older one back', async () => {
      await box.focus()
      await page.keyboard.press('Control+z')
      await page.waitForTimeout(400)
      await expect(chips).toHaveCount(1)
      expect(await contents()).toEqual(['beds/a/config.json: { "bed": "a" }\n'])
      await page.keyboard.press('Control+Shift+z')
      await page.waitForTimeout(400)
      expect(await contents()).toEqual(['beds/a/config.json: NEW { "bed": "a" }\n'])
    })
    await step('5 another file of that name', async () => {
      await link('the other').click()
      await expect(page.getByText('"bed": "b"').first()).toBeVisible({ timeout: 30_000 })
      await add.click()
      await expect(chips).toHaveCount(2)
      expect((await contents()).length).toBe(2)
      await page.screenshot({ path: `${PICS}/5-two-files.png` })
    })
    await step('6 nothing was sent', async () => {
      expect(await said()).toBe(before)
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
