import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, appendFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('a table after the review', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('data/kept.txt', 'x\n')
  put('src/plan.ts', '// the plan of the garden\n')
  put('orders.csv', 'id,what,much\n1,apples,3\n2,pears,4\n3,plums,5\n')
  put('names.csv', 'Name, First;Age;City\nDoe, Jane;5;Bern\nRoe, Al;6;Ulm\n')
  put('old.csv', Buffer.from('drink,much\ncaf\u00e9,3\n', 'latin1'))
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
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text: 'See [the orders](orders.csv), [the names](names.csv), [the old one](old.csv) and the [`src/plan.ts`](vscode://file/repo/src/plan.ts).' }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    await step('5 a link whose address is not supported', async () => {
      await expect(page.getByText('and the', { exact: false }).first()).toBeVisible()
      await expect(page.locator('a[href=""]')).toHaveCount(0)
      const code = page.getByRole('button').filter({ has: page.locator('code', { hasText: 'src/plan.ts' }) }).first()
      await code.click()
      await expect(page.getByText('// the plan of the garden').first()).toBeVisible({ timeout: 20_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
