import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 } })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const AFTER = process.env.TRY_SIDE === 'after'
const say = (...words: unknown[]) => console.log('TRY', process.env.TRY_SIDE, ...words)
type Stack = Parameters<typeof openSession>[1]

/** A made-up checkout, its chat, and the IDE's Source control on it. */
async function open(page: Page, stack: Stack, name: string, conflict: (git: (...args: string[]) => string, dir: string) => void) {
  mkdirSync(PICS, { recursive: true })
  page.setDefaultTimeout(15_000)
  const shop = path.join(mkdtempSync('/tmp/shop-'), 'shop')
  mkdirSync(shop)
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd: shop, encoding: 'utf8' }).stdout.trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Ada')
  git('config', 'user.email', 'ada@example.com')
  writeFileSync(path.join(shop, 'retry.ts'), 'export const attempts = 3\n')
  writeFileSync(path.join(shop, 'notes.md'), 'Notes\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'Begin')
  // What the worker keeps beside itself is not part of the repository.
  writeFileSync(path.join(shop, '.git/info/exclude'), 'data/\n.iii/\nconfig/\n')
  conflict(git, shop)
  const log = openSync(path.join(PICS, `${name}-ide.log`), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], {
    cwd: shop, // the page opens the worker's folder
    env: { ...process.env, III_IDE_UI_WATCH: path.join(REPO, 'ide/ui/dist') },
    stdio: ['ignore', log, log],
  })
  await expect
    .poll(async () => {
      try {
        return ((await stack.invoke('shell::exec', { command: 'git', args: ['--version'], cwd: shop })) as { exit_code: number }).exit_code
      } catch {
        return null
      }
    }, { timeout: 30_000 })
    .toBe(0)
  await stack.invoke('session::patch-meta', { session_id: stack.ready.session.id, set: { fs_scope: { root: shop } } })
  await openSession(page, stack)
  await page.evaluate(() => {
    window.location.hash = '#/worker/ide'
  })
  await page.getByRole('button', { name: 'Source control', exact: true }).first().click({ timeout: 30_000 })
  await expect(page.locator('.shui-ctree-row').first()).toBeVisible({ timeout: 20_000 })
  const shot = async (title: string) => {
    await page.mouse.move(2, 2)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${PICS}/${name}-${title}.png` })
    await page.locator('.shui-commit').first().screenshot({ path: `${PICS}/${name}-${title}-panel.png` }).catch(() => undefined)
  }
  const commit = async (message: string) => {
    await page.getByRole('textbox', { name: 'Commit message' }).fill(message)
    await page.getByRole('button', { name: 'Commit', exact: true }).click()
    const note = page.locator('.shui-commit-note')
    await expect(note).toBeVisible({ timeout: 20_000 })
    const text = (await note.innerText()).trim()
    say(name, 'note:', text)
    return text
  }
  const tick = (file: string) => page.locator('.shui-ctree-row', { hasText: file }).getByRole('checkbox')
  return { git, shop, ide, shot, commit, tick }
}

test('a stash that conflicts', async ({ page, stack }) => {
  const t = await open(page, stack, 'stash', (git, shop) => {
    writeFileSync(path.join(shop, 'retry.ts'), 'export const attempts = 5\n')
    writeFileSync(path.join(shop, 'notes.md'), 'Notes\n\nTry five times.\n')
    git('stash')
    writeFileSync(path.join(shop, 'retry.ts'), 'export const attempts = 4\n')
    git('commit', '-q', '-a', '-m', 'Four attempts')
    git('stash', 'pop')
  })
  try {
    await t.shot('1-opened')
    say('ticked at first', await t.tick('retry.ts').isChecked(), await t.tick('notes.md').isChecked())
    if (AFTER) {
      await expect(t.tick('retry.ts')).not.toBeChecked()
      await t.tick('retry.ts').click()
    }
    const note = await t.commit('Try five times')
    await t.shot('2-commit')
    const recorded = t.git('show', 'HEAD:retry.ts')
    say('HEAD holds markers', recorded.includes('<<<<<<<'))
    expect(recorded.includes('<<<<<<<')).toBe(!AFTER)
    if (!AFTER) return
    expect(note).toContain('retry.ts still has conflict markers')
    writeFileSync(path.join(t.shop, 'retry.ts'), 'export const attempts = 5\n')
    await t.commit('Try five times')
    await expect.poll(() => t.git('show', 'HEAD:retry.ts')).toBe('export const attempts = 5')
    await t.shot('3-resolved')
    expect(t.git('status', '--porcelain')).toBe('')
  } finally {
    t.ide.kill('SIGTERM')
  }
})

test('a merge that conflicts', async ({ page, stack }) => {
  const t = await open(page, stack, 'merge', (git, shop) => {
    git('switch', '-q', '-c', 'side')
    writeFileSync(path.join(shop, 'retry.ts'), 'export const attempts = 5\n')
    writeFileSync(path.join(shop, 'notes.md'), 'Notes\n\nTry five times.\n')
    git('commit', '-q', '-a', '-m', 'Five attempts')
    git('switch', '-q', 'main')
    writeFileSync(path.join(shop, 'retry.ts'), 'export const attempts = 4\n')
    git('commit', '-q', '-a', '-m', 'Four attempts')
    git('merge', 'side')
    writeFileSync(path.join(shop, 'retry.ts'), 'export const attempts = 5\n')
  })
  try {
    if (AFTER) {
      const first = await t.commit('Merge side')
      expect(first).toContain('retry.ts is still in conflict')
      await t.shot('1-not-ticked')
      await t.tick('retry.ts').click()
    }
    const note = await t.commit('Merge side')
    await t.shot('2-commit')
    const parents = t.git('rev-list', '--parents', '-n1', 'HEAD').split(' ').length - 1
    say('parents of HEAD', parents)
    expect(parents).toBe(AFTER ? 2 : 1)
    if (!AFTER) expect(note).toContain('partial commit')
  } finally {
    t.ide.kill('SIGTERM')
  }
})

test('rolling back a name with brackets', async ({ page, stack }) => {
  const t = await open(page, stack, 'brackets', (git, shop) => {
    for (const file of ['[id].ts', 'i.ts']) writeFileSync(path.join(shop, file), 'base\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'Pages')
    for (const file of ['[id].ts', 'i.ts']) writeFileSync(path.join(shop, file), 'mine\n')
  })
  try {
    const row = page.locator('.shui-ctree-row', { hasText: '[id].ts' })
    await row.hover()
    await row.getByRole('button', { name: 'Rollback [id].ts' }).click()
    const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'))
    await t.shot('1-dialog')
    await dialog.getByRole('button', { name: /^Rollback/ }).last().click()
    await expect.poll(() => readFileSync(path.join(t.shop, '[id].ts'), 'utf8'), { timeout: 15_000 }).toBe('base\n')
    const other = readFileSync(path.join(t.shop, 'i.ts'), 'utf8')
    say('i.ts afterwards', JSON.stringify(other))
    await t.shot('2-after')
    expect(other).toBe(AFTER ? 'mine\n' : 'base\n')
  } finally {
    t.ide.kill('SIGTERM')
  }
})
