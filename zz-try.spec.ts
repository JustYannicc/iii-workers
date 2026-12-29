import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const [COMPOSED, DECOMPOSED] = ['\u{dc}bersicht', 'U\u{308}bersicht']

test('a pasted place, and names in two spellings', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('src/pty.rs', Array.from({ length: 2000 }, (_, i) => `// pty line ${i + 1} end`).join('\n'))
  put('src/pty_tests.rs', '// the tests\n')
  put('docs/plan.txt', 'the plan\n')
  put('src/gate.js', 'garden.open(1)\n')
  put(`docs/${DECOMPOSED}.txt`, 'saved by Finder\n')
  put(`notes/${COMPOSED}.txt`, 'typed by hand\n')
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
      await page.screenshot({ path: `${PICS}/${name.replace(/\W+/g, '-').slice(0, 50)}-failed.png` }).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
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
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text: 'The plan is in [the plan](docs/plan.txt).' }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const goTo = page.getByRole('combobox', { name: 'Go to file' })
    const files = page.getByRole('listbox', { name: 'Files' }).getByRole('option')
    const paste = async (text: string) => {
      await page.getByText('the plan').first().waitFor({ timeout: 10_000 })
      await page.locator('.monaco-editor').first().click()
      await page.keyboard.press('Alt+p')
      await goTo.fill(text)
    }
    await step('1 the IDE opens', async () => {
      await page.getByRole('button', { name: 'the plan', exact: true }).first().click()
      await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 20_000 })
    })
    await step('2 a place in Go to file', async () => {
      await paste('src/pty.rs:1234')
      await expect(files.first()).toContainText('pty.rs', { timeout: 10_000 })
      say('rows', await files.allTextContents())
      await page.screenshot({ path: `${PICS}/2-dialog.png` })
      await page.keyboard.press('Enter')
      await expect(page.getByText('// pty line 1234 end')).toBeVisible({ timeout: 10_000 })
    })
    await step('3 the same file at another line, with the whole path', async () => {
      await paste(`${shop}/src/pty.rs:77:4`)
      await expect(files.first()).toContainText('pty.rs', { timeout: 10_000 })
      await page.keyboard.press('Enter')
      await expect(page.getByText('// pty line 77 end')).toBeVisible({ timeout: 10_000 })
      await expect(page.getByText('// pty line 1234 end')).toHaveCount(0)
    })
    await step('4 an umlaut typed as one character', async () => {
      await paste(COMPOSED.toLowerCase())
      await expect(files).toHaveCount(2, { timeout: 10_000 })
      say('rows', await files.allTextContents())
      await page.screenshot({ path: `${PICS}/4-dialog.png` })
      await files.filter({ hasText: 'docs/' }).click()
      await expect(page.getByText('saved by Finder').first()).toBeVisible({ timeout: 10_000 })
    })
    await step('5 a place in the palette', async () => {
      await page.keyboard.press('Control+k')
      const field = page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first()
      await field.fill('#src/pty.rs:1500')
      const row = page.getByRole('dialog').getByRole('button').filter({ hasText: 'pty.rs' }).first()
      await expect(row).toBeVisible({ timeout: 10_000 })
      await page.screenshot({ path: `${PICS}/5-palette.png` })
      await row.click()
      await expect(page.getByText('// pty line 1500 end')).toBeVisible({ timeout: 10_000 })
    })
    await step('6 the @ menu', async () => {
      const box = page.locator('[data-lexical-editor="true"]').first()
      await box.click()
      await page.keyboard.type(`Read @${COMPOSED}`, { delay: 20 })
      const rows = page.getByRole('option').filter({ hasText: /bersicht/ }).or(page.getByRole('menuitem').filter({ hasText: /bersicht/ }))
      await expect(rows).toHaveCount(2, { timeout: 10_000 })
      await page.screenshot({ path: `${PICS}/6-menu.png` })
      await rows.filter({ hasText: 'docs' }).click()
      await expect(box).toContainText('bersicht')
      say('box', await box.textContent())
    })
    await step('7 text with a dot and a bracket', async () => {
      await page.getByRole('button', { name: 'the plan', exact: true }).first().click()
      await page.keyboard.press('Control+k')
      await page.getByRole('dialog').getByRole('textbox').fill('>search in files')
      await page.getByRole('dialog').getByRole('button', { name: /Search in files/ }).first().click()
      const field = page.getByRole('textbox', { name: 'Search query' })
      await field.fill('garden.open(')
      await field.press('Enter')
      await expect(page.getByText('gate.js').first()).toBeVisible({ timeout: 10_000 })
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${PICS}/7-search.png` })
      await field.fill('garden.shut(')
      await field.press('Enter')
      await expect(page.getByText('gate.js')).toHaveCount(0, { timeout: 10_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
