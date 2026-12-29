import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('Markdown opens as finished text', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('docs/plan.md', '# The plan\n\n- water the **pear** tree\n- prune the plum\n')
  put('docs/page.html', '<h1>A page</h1>')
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
    const text = 'Read [the plan](docs/plan.md), [its second point](docs/plan.md:4) and [the page](docs/page.html).'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const heading = page.getByRole('heading', { name: 'The plan' })
    const source = page.getByText('- water the **pear** tree')
    await step('1 as before the source', async () => {
      await link('the plan').click()
      await expect(source.first()).toBeVisible({ timeout: 30_000 })
      await expect(heading).toHaveCount(0)
    })
    await step('2 the setting', async () => {
      await page.goto(new URL('#/config/ide', page.url()).href)
      const row = page.getByRole('switch', { name: 'Open Markdown as finished text' })
      if (!(await row.isVisible().catch(() => false))) {
        await page.getByRole('button', { name: /settings/i }).first().click()
        await page.getByText(/^IDE$/).last().click()
      }
      await expect(row).not.toBeChecked({ timeout: 20_000 })
      await row.click()
      await expect(row).toBeChecked()
      await row.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${PICS}/2-setting.png` })
    })
    // Whatever happened above, on for the rest.
    await page.evaluate(() => localStorage.setItem('iii::ide::editor-prefs', JSON.stringify({ renderMarkdown: true })))
    await openSession(page, stack)
    await step('3 finished text', async () => {
      await link('the plan').click()
      await expect(heading.first()).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(500)
    })
    await step('4 its source is one click away', async () => {
      await page.getByRole('button', { name: 'Show source' }).click()
      await expect(source.first()).toBeVisible()
      await page.getByRole('button', { name: 'Show preview' }).click()
      await expect(heading.first()).toBeVisible()
    })
    await step('5 a link to a line opens the source', async () => {
      await link('its second point').click()
      await expect(page.getByText('- prune the plum').first()).toBeVisible({ timeout: 15_000 })
      await expect(heading).toHaveCount(0)
    })
    await step('6 an HTML page stays its source', async () => {
      await link('the page').click()
      await expect(page.getByText('<h1>A page</h1>').first()).toBeVisible({ timeout: 15_000 })
    })
    await step('7 a new file can be written at once', async () => {
      await page.keyboard.press('Control+k')
      await page.keyboard.type('New file')
      await expect(page.getByText('Run command')).toBeVisible()
      await page.waitForTimeout(500)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1_000)
      await page.screenshot({ path: `${PICS}/7-naming.png` })
      await page.keyboard.type('fresh.md')
      await page.keyboard.press('Enter')
      await expect(page.getByRole('tab', { name: /fresh\.md/ }).first()).toBeVisible({ timeout: 15_000 })
      await expect(page.getByRole('button', { name: 'Show preview' })).toBeVisible({ timeout: 15_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
