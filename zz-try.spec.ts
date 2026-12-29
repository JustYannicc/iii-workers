import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('a file link opens what the chat changed', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('src/gate.ts', 'export const open = 1\nexport const wide = 1\n')
  put('src/shed.ts', 'export const shed = 1\n')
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
    // Two turns that changed the gate, recorded as the harness has them recorded.
    const gate = path.join(shop, 'src/gate.ts')
    const change = async (turn_id: string, text: string) => {
      const input = { session_id, turn_id, metadata: { fs_scope: { root: shop } }, call: { id: `call-${turn_id}`, function_id: 'coder::update-file', arguments: { files: [{ path: gate, ops: [] }] } } }
      say('pre', await call('shell::turns::on-pre-call', input))
      writeFileSync(gate, text)
      say('post', await call('shell::turns::on-post-call', { ...input, result: { is_error: false, details: {} } }))
      await page.waitForTimeout(300)
    }
    await change('turn-one', 'export const open = 2\nexport const wide = 1\n')
    await change('turn-two', 'export const open = 2\nexport const wide = 9\n')
    say('turns', await call('shell::turns::list', { session_id }))
    const text = 'I changed [the gate](src/gate.ts:2) and only read [the shed](src/shed.ts).'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const menu = page.getByRole('menu')
    const rows = () => menu.getByRole('menuitem').allTextContents()
    await step('1 the menu of a changed file', async () => {
      await link('the gate').click({ button: 'right' })
      await expect(menu).toBeVisible()
      say('rows', await rows())
      expect(await rows()).toContain('Open diff')
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/1-menu.png` })
    })
    await step('2 it opens the last change', async () => {
      await menu.getByRole('menuitem', { name: 'Open diff' }).click()
      await expect(page.getByText('wide = 9').first()).toBeVisible({ timeout: 30_000 })
      await expect(page.getByText('wide = 1').first()).toBeVisible()
      // The first turn's change is not in it.
      await expect(page.getByText('open = 1')).toHaveCount(0)
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${PICS}/2-diff.png` })
    })
    await step('3 a click still opens the file', async () => {
      await link('the gate').click()
      await expect(page.getByRole('button', { name: 'Compare with' }).first()).toBeVisible({ timeout: 15_000 })
    })
    await step('4 no such row for a file it only read', async () => {
      await link('the shed').click({ button: 'right' })
      await expect(menu).toBeVisible()
      say('rows', await rows())
      expect(await rows()).not.toContain('Open diff')
      await page.keyboard.press('Escape')
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
