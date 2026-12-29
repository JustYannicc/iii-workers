import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('a link to a file only a sub-agent has', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const top = mkdtempSync('/tmp/garden-')
  const shop = path.join(top, 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(top, file)), { recursive: true })
    writeFileSync(path.join(top, file), text)
  }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: shop, stdio: 'pipe' })
  put('garden/src/gate.ts', '// the gate of the garden\n')
  put('garden/docs/plan.md', 'the plan of the garden\n')
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'first')
  for (const tree of ['one', 'two', 'late']) git('worktree', 'add', '-q', '-b', `agent-${tree}`, path.join(top, tree))
  put('one/docs/found.md', 'what the first one found\n')
  put('one/src/gate.ts', '// the gate the first one changed\n')
  put('one/docs/both.md', 'both, the first\n')
  put('two/docs/both.md', 'both, the second\n')
  put('late/docs/late.md', 'came later\n')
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
    const helper = async (tree: string) => {
      const folder = path.join(top, tree)
      const made = await call('session::create', { title: tree, metadata: { parent_session_id: session_id, spawned_by: session_id, fs_scope: { root: folder }, worktree: { branch: `agent-${tree}`, folder } } })
      say('sub-agent', tree, made.error ?? 'made')
    }
    await helper('one')
    await helper('two')
    await page.waitForTimeout(50)
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text: 'The first one wrote [the find](docs/found.md) and `./docs/found.md`. It changed [the gate](src/gate.ts). Each has [its own](docs/both.md). Nothing in [the last](docs/late.md).' }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await page.waitForTimeout(1_100)
    await helper('late')
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const text = (words: string) => page.locator('.monaco-editor, .shui-markdown-preview').getByText(words).first()
    const rows = page.getByRole('menu', { name: 'Files this link can mean' }).getByRole('menuitem')
    await step('1 a file only the sub-agent has', async () => {
      await link('the find').click()
      await expect(text('what the first one found')).toBeVisible({ timeout: 20_000 })
    })
    await step('2 one that the chat has too', async () => {
      await link('the gate').click()
      await expect(text('the gate of the garden')).toBeVisible({ timeout: 15_000 })
      await expect(rows).toHaveCount(0)
    })
    await step('3 the same with a dot and a slash', async () => {
      await page.getByRole('button', { name: /found\.md/ }).first().click()
      await expect(text('what the first one found')).toBeVisible({ timeout: 15_000 })
    })
    await step('4 two sub-agents have one', async () => {
      await link('its own').click()
      await expect(rows).toHaveCount(2, { timeout: 15_000 })
      say('rows', await rows.allTextContents())
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${PICS}/4-menu.png` })
      await rows.filter({ hasText: 'two' }).click()
      await expect(text('both, the second')).toBeVisible({ timeout: 15_000 })
    })
    await step('5 one that started after the reply', async () => {
      await link('the last').click()
      await page.waitForTimeout(3_000)
      await expect(page.getByText('came later')).toHaveCount(0)
      await expect(rows).toHaveCount(0)
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
