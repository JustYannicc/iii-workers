import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('a short path opens the file it means', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('packages/api/src/gate.ts', Array.from({ length: 30 }, (_, i) => `// gate line ${i + 1}`).join('\n'))
  put('packages/web/app/[id].tsx', '// the page of one pear\n')
  put('beds/a/plan.md', 'bed a\n')
  put('beds/b/plan.md', 'bed b\n')
  put('shed.md', 'the shed at the root\n')
  put('beds/shed.md', 'another shed\n')
  put('node_modules/x/gate.ts', '// not this one\n')
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const home = path.join(path.dirname(shop), 'ada')
  mkdirSync(home)
  writeFileSync(path.join(home, 'plum.md'), 'plums are at home\n')
  const start = (env: NodeJS.ProcessEnv) => spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, env, stdio: ['ignore', log, log] })
  const { HOME: _home, ...homeless } = process.env
  let ide = start(homeless)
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
    const text = 'The check is in [the gate](gate.ts:12), the page in `app/[id].tsx`, the tools in `garden/shed.md`. Both beds have a `plan.md`, and `gone.ts` is no more. At home: `~/plum.md`.'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    await step('1 a bare name with a line', async () => {
      await link('the gate').click()
      await expect(page.getByText('// gate line 12').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('2 the end of a path, with brackets', async () => {
      await link('app/[id].tsx').click()
      await expect(page.getByText('// the page of one pear').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('3 a path from above the folder', async () => {
      await link('garden/shed.md').click()
      await expect(page.getByText('the shed at the root').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('4 several fit', async () => {
      await link('plan.md').click()
      const alert = page.getByRole('alert').filter({ hasText: 'Several files fit' }).first()
      await expect(alert).toBeVisible({ timeout: 15_000 })
      say('alert', await alert.textContent())
    })
    await step('5 none fits', async () => {
      await link('gone.ts').click()
      await expect(page.getByText('This file is no longer here').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('6 nobody says where home is', async () => {
      await link('~/plum.md').click()
      const alert = page.getByRole('alert').filter({ hasText: '~/plum.md could not be opened' }).first()
      await expect(alert).toBeVisible({ timeout: 20_000 })
      say('alert', await alert.textContent())
      await page.screenshot({ path: `${PICS}/6-no-home.png` })
      // Asked again while nobody knows: the notice goes and comes back.
      await page.evaluate(() => {
        const seen = { gone: false }
        ;(window as unknown as { seen: typeof seen }).seen = seen
        new MutationObserver(() => {
          if (!document.body.textContent?.includes('~/plum.md could not be opened')) seen.gone = true
        }).observe(document.body, { childList: true, subtree: true })
      })
      await alert.getByRole('button', { name: 'Retry' }).click()
      await expect.poll(() => page.evaluate(() => (window as unknown as { seen: { gone: boolean } }).seen.gone)).toBe(true)
      await expect(alert).toBeVisible({ timeout: 20_000 })
      ide.kill()
      await page.waitForTimeout(2_000)
      ide = start({ ...process.env, HOME: home })
      for (let i = 0; i < 30; i++) {
        const got = await call('shell::workspace::roots', {})
        if (got.home) break
        await page.waitForTimeout(1_000)
      }
      // The page starts anew with the worker, and asks by itself.
      await expect(page.getByText('plums are at home').first()).toBeVisible({ timeout: 30_000 })
      await expect(alert).toHaveCount(0)
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
