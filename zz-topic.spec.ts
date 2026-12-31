import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('every way a file is named in a chat', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const top = mkdtempSync('/tmp/orchard-')
  const shop = path.join(top, 'orchard')
  const home = path.join(top, 'home')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(top, file)), { recursive: true })
    writeFileSync(path.join(top, file), text)
  }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: shop, stdio: 'pipe' })
  put('orchard/src/gate.ts', Array.from({ length: 80 }, (_, i) => `// step ${i + 1} of the gate`).join('\n'))
  put('orchard/packages/api/src/pump.ts', '// the only pump\n')
  put('orchard/packages/api/src/tap.ts', '// the tap of the api\n')
  put('orchard/packages/web/src/tap.ts', '// the tap of the web\n')
  put('orchard/src/webhooks/retry.ts', '// try again\n')
  put('orchard/.github/workflows/ci.yml', 'name: checks\n')
  put('orchard/data/orders.csv', 'tree,apples\noak,0\nelstar,12\n')
  put('pantry/jars.md', 'eleven jars\n')
  put('home/.notes/rules.md', 'the rules at home\n')
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'first')
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/topic-${name.replace(/\W+/g, '-').slice(0, 50)}-failed.png` }).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
    await page.screenshot({ path: `${PICS}/topic-${name.replace(/\W+/g, '-').slice(0, 50)}.png` }).catch(() => undefined)
  }
  const session_id = stack.ready.session.id
  const call = async (id: string, payload: Record<string, unknown>) => {
    try { return (await stack.invoke(id, payload)) as Record<string, unknown> } catch (error) { return { error: String((error as Error).message ?? error) } }
  }
  await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } })
  const text = [
    'The gate opens at `src/gate.ts:47-51`.',
    `Reviewed: ${shop}/src/gate.ts:12-15 looks right.`,
    'The [pump](pump.ts) and the [tap](tap.ts), then `data/orders.csv`.',
    'Hooks are in `src/webhooks/`, checks in `.github/workflows/`, nothing in `src/gone/`.',
    `The jars stand in [the pantry](${top}/pantry/). Rules: \`~/.notes/rules.md\`.`,
    'A [label with `src/gate.ts:3`](vscode://file/x).',
  ].join('\n\n')
  await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
  await openSession(page, stack)
  const link = (name: string | RegExp) => page.locator('[data-message-role="assistant"]').last().getByRole('button', { name, exact: typeof name === 'string' }).first()
  const shown = (words: string) => page.locator('.monaco-editor, .shui-markdown-preview').getByText(words).first()
  const rows = page.getByRole('menu', { name: 'Files this link can mean' }).getByRole('menuitem')
  await step('0 no IDE and nobody who can add it', async () => {
    await link('src/gate.ts:47-51').click()
    await expect(page.getByText(/Can't tell whether the IDE is installed/).first()).toBeVisible({ timeout: 25_000 })
    await page.keyboard.press('Escape')
  })
  const log = openSync(path.join(PICS, 'ide-topic.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, env: { ...process.env, HOME: home }, stdio: ['ignore', log, log] })
  try {
    for (let i = 0; i < 40; i++) {
      const got = await call('shell::exec', { command: 'pwd', args: [], cwd: shop })
      if (got.exit_code === 0) break
      if (i === 39) say('the shell never answered', got)
      await page.waitForTimeout(1_000)
    }
    await step('1 lines in backticks', async () => {
      await link('src/gate.ts:47-51').click()
      await expect(shown('step 47 of the gate')).toBeVisible({ timeout: 25_000 })
    })
    await step('2 a whole path in running text', async () => {
      await link('gate.ts:12-15').click()
      await expect(shown('step 12 of the gate')).toBeVisible({ timeout: 15_000 })
    })
    await step('3 a short path', async () => {
      await link('pump').click()
      await expect(shown('the only pump')).toBeVisible({ timeout: 15_000 })
    })
    await step('4 two files fit', async () => {
      await link('tap').click()
      await expect(rows).toHaveCount(2, { timeout: 15_000 })
      say('rows', await rows.allTextContents())
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${PICS}/topic-4-menu.png` })
      await rows.filter({ hasText: 'web' }).click()
      await expect(shown('the tap of the web')).toBeVisible({ timeout: 15_000 })
    })
    await step('5 a table', async () => {
      await link('data/orders.csv').click()
      await expect(page.getByText('elstar').first()).toBeVisible({ timeout: 15_000 })
    })
    await step('6 a file at home', async () => {
      await link('~/.notes/rules.md').click()
      await expect(shown('the rules at home')).toBeVisible({ timeout: 20_000 })
    })
    await step('7 back in the project', async () => {
      await link('src/gate.ts:3').click()
      await expect(shown('step 3 of the gate')).toBeVisible({ timeout: 20_000 })
    })
    const inTree = (name: string) => page.locator(`[data-type="item"][data-item-path$="${name}"]`).first()
    await step('8 a folder in the tree', async () => {
      await link('src/webhooks/').click()
      await expect(inTree('retry.ts')).toBeVisible({ timeout: 15_000 })
    })
    await step('9 a hidden folder', async () => {
      await link('.github/workflows/').click()
      await expect(inTree('ci.yml')).toBeVisible({ timeout: 15_000 })
    })
    await step('10 a folder that is not there', async () => {
      await link('src/gone/').click()
      await expect(page.getByText('Folder could not be opened')).toBeVisible({ timeout: 15_000 })
    })
    await step('11 a folder elsewhere', async () => {
      await link('the pantry').click()
      await expect(inTree('jars.md')).toBeVisible({ timeout: 15_000 })
      await expect(page.getByText('Folder could not be opened')).toHaveCount(0)
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
