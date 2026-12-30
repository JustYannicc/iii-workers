import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)
const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

/** A second of a tone. */
function wav(): Buffer {
  const rate = 8000
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + rate, 4); head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34)
  head.write('data', 36); head.writeUInt32LE(rate, 40)
  return Buffer.concat([head, Buffer.from(Array.from({ length: rate }, (_, i) => 128 + Math.round(60 * Math.sin(i / 3))))])
}
/** One pixel each. */
const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const GREEN = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test('files open as what they are', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/orchard-'), 'orchard')
  const put = (file: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), content)
  }
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('apples.csv', 'tree;apples\noak;0\nelstar;12\n')
  put('tree.mmd', 'graph TD\n  Seed --> Tree\n  Tree --> Apple\n')
  put('bell.wav', wav())
  put('plot.png', RED)
  put('film.mp4', 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 9\n')
  put('note.md', '# Harvest\n\nTwelve apples.\n')
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await page.keyboard.press('Escape').catch(() => undefined)
    }
    await page.screenshot({ path: `${PICS}/kinds-${name.replace(/\W+/g, '-').slice(0, 50)}.png` }).catch(() => undefined)
  }
  const session_id = stack.ready.session.id
  const call = async (id: string, payload: Record<string, unknown>) => {
    try { return (await stack.invoke(id, payload)) as Record<string, unknown> } catch (error) { return { error: String((error as Error).message ?? error) } }
  }
  const log = openSync(path.join(PICS, 'ide-kinds.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, stdio: ['ignore', log, log] })
  try {
    for (let i = 0; i < 40; i++) {
      const got = await call('shell::exec', { command: 'pwd', args: [], cwd: shop })
      if (got.exit_code === 0) break
      if (i === 39) say('the shell never answered', got)
      await page.waitForTimeout(1_000)
    }
    await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } })
    const text = 'See [the table](apples.csv), [the tree](tree.mmd), [the bell](bell.wav), [the plot](plot.png), [the film](film.mp4) and [the note](note.md).'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.locator('[data-message-role="assistant"]').last().getByRole('button', { name, exact: true }).first()
    await step('1 a table', async () => {
      await link('the table').click()
      const grid = page.getByRole('grid').first()
      await expect(grid.getByText('elstar')).toBeVisible({ timeout: 25_000 })
      await grid.getByText('12', { exact: true }).click()
      await expect(page.getByLabel('Selected cell')).toContainText('12')
    })
    await step('2 the table follows the disk', async () => {
      put('apples.csv', 'tree;apples\noak;0\nelstar;12\nboskoop;7\n')
      await expect(page.getByRole('grid').first().getByText('boskoop')).toBeVisible({ timeout: 20_000 })
    })
    await step('3 a diagram', async () => {
      await link('the tree').click()
      await expect(page.locator('.shui-markdown-preview img, .shui-markdown-preview svg').first()).toBeVisible({ timeout: 25_000 })
    })
    await step('4 a sound that waits', async () => {
      await link('the bell').click()
      const audio = page.locator('.shui-media-preview audio')
      await expect(audio).toBeVisible({ timeout: 15_000 })
      await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.duration), { timeout: 10_000 }).toBeCloseTo(1, 1)
      expect(await audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true)
    })
    await step('5 an open picture changes in its viewer', async () => {
      await link('the plot').click()
      const small = page.locator('.shui-image-thumb')
      await small.click({ timeout: 15_000 })
      const large = page.getByRole('dialog').locator('img').first()
      await expect(large).toBeVisible({ timeout: 10_000 })
      const before = await large.getAttribute('src')
      put('plot.png', GREEN)
      await expect.poll(() => large.getAttribute('src'), { timeout: 20_000 }).not.toBe(before)
      await expect(page.getByRole('dialog')).toHaveCount(1)
      await page.keyboard.press('Escape')
    })
    await step('6 text with the name of a film', async () => {
      await link('the film').click()
      await expect(page.locator('.monaco-editor').getByText('git-lfs').first()).toBeVisible({ timeout: 15_000 })
    })
    await step('7 Markdown opens as its source', async () => {
      await link('the note').click()
      await expect(page.locator('.monaco-editor').getByText('# Harvest').first()).toBeVisible({ timeout: 15_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
