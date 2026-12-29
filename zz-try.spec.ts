import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('a link finds the file where the agent worked', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  const other = path.join(path.dirname(shop), 'orchard')
  const there = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(other, file)), { recursive: true })
    writeFileSync(path.join(other, file), text)
  }
  put('packages/api/gate.ts', '// the gate of the api\n')
  put('packages/web/gate.ts', '// the gate of the web\n')
  put('src/both.ts', '// both, in the garden\n')
  there('src/both.ts', '// both, in the orchard\n')
  there('.git/HEAD', 'ref: refs/heads/main\n')
  there('plan.md', 'the plan of the orchard\n')
  put('beds/plan.md', 'the plan of the garden\n')
  put('packages/api/latch.ts', '// the latch\n')
  there('src/press.ts', Array.from({ length: 30 }, (_, i) => `// press line ${i + 1}`).join('\n'))
  there('deep/down/cider.md', 'cider in the orchard\n')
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
    const said = (content: unknown[], stop_reason: string) => call('session::append', { session_id, message: { role: 'assistant', content, stop_reason, model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    const ran = async (id: string, args: Record<string, unknown>) => {
      say('call', await said([{ type: 'function_call', id, function_id: 'shell::exec', arguments: args }], 'function_call'))
      say('result', await call('session::append', { session_id, message: { role: 'function_result', function_call_id: id, function_id: 'shell::exec', content: [{ type: 'text', text: 'done' }], is_error: false, timestamp: Date.now() } }))
    }
    await ran('call-a', { command: `cd ${other} && ls` })
    await ran('call-b', { command: 'ls', args: [], cwd: path.join(shop, 'packages/api') })
    await ran('call-c', { command: `cd ${path.join(path.dirname(shop), 'gone')} && ls` })
    await ran('call-d', { command: 'date' })
    await said([{ type: 'text', text: 'I fixed [the press](src/press.ts:12). The check is in `gate.ts`, the recipe in `cider.md`. `src/both.ts` stays, the `plan.md` too, `latch.ts` is new, and `gone.ts` is no more.' }], 'end')
    const page1 = await call('session::messages-tail', { session_id })
    say('left out', JSON.stringify(page1).split('"elided":true').length - 1)
    const asked: string[] = []
    page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => { if (String(payload).includes('session::messages-range')) asked.push('range') }))
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    await step('1 a path in the other checkout', async () => {
      const before = asked.length
      await link('the press').click()
      await expect(page.getByText('// press line 12').first()).toBeVisible({ timeout: 30_000 })
      say('asked for the calls', asked.length - before)
    })
    const several = page.getByRole('alert').filter({ hasText: 'Several files fit' })
    await step('2 one file, found in two ways', async () => {
      await link('latch.ts').click()
      await expect(page.getByText('// the latch').first()).toBeVisible({ timeout: 30_000 })
      await expect(several).toHaveCount(0)
    })
    await step('2b two of a name in the chat s folder', async () => {
      await link('gate.ts').click()
      await expect(several.first()).toBeVisible({ timeout: 15_000 })
      say('alert', await several.first().textContent())
    })
    await step('2c one here and one there', async () => {
      await link('plan.md').click()
      await expect(several.filter({ hasText: 'beds/plan.md' }).first()).toBeVisible({ timeout: 15_000 })
      say('alert', await several.filter({ hasText: 'beds/plan.md' }).first().textContent())
      await expect(page.getByText('the plan of the')).toHaveCount(0)
    })
    await step('3 a bare name in the other checkout', async () => {
      await link('cider.md').click()
      await expect(page.getByText('cider in the orchard').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('4 the chat s own folder first', async () => {
      await link('src/both.ts').click()
      await expect(page.getByText('// both, in the garden').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('5 none fits', async () => {
      await link('gone.ts').click()
      await expect(page.getByText('This file is no longer here').first()).toBeVisible({ timeout: 30_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
