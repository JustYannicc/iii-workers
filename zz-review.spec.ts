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
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text: 'See [the orders](orders.csv), [the names](names.csv), [the old one](old.csv) and [`names.csv`](vscode://file/x/names.csv).' }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const grid = page.getByRole('grid')
    const note = page.getByRole('note')
    const chosen = () => page.locator('.shui-grid-cell[aria-selected="true"]').first()
    const focused = () => grid.evaluate((el) => el === document.activeElement)
    await step('1 the keyboard stays while rows are added', async () => {
      await link('the orders').click()
      await expect(note).toContainText('3 rows, 3 columns', { timeout: 20_000 })
      await grid.focus()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await expect(chosen()).toHaveText('2')
      for (const n of [4, 5]) {
        appendFileSync(path.join(shop, 'orders.csv'), `${n},figs,${n}\n`)
        await expect(note).toContainText(`${n} rows`, { timeout: 15_000 })
        expect(await focused()).toBe(true)
        await page.keyboard.press('ArrowDown')
      }
      await expect(chosen()).toHaveText('4')
    })
    await step('2 the ring is whole', async () => {
      const ring = await page.locator('.shui-grid-frame').evaluate((el) => { const s = getComputedStyle(el, '::after'); return { style: s.outlineStyle, width: s.outlineWidth, z: s.zIndex, content: s.content } })
      say('ring', ring)
      expect(ring).toMatchObject({ style: 'solid', width: '1px', z: '3' })
      await page.locator('.shui-table-preview').screenshot({ path: `${PICS}/2-ring.png` })
      await page.emulateMedia({ forcedColors: 'active' })
      await page.locator('.shui-table-preview').screenshot({ path: `${PICS}/2-ring-forced.png` })
      await page.emulateMedia({ forcedColors: 'none' })
    })
    await step('3 semicolons with a comma in each name', async () => {
      await link('the names').click()
      await expect(note).toContainText('2 rows, 3 columns', { timeout: 15_000 })
      await expect(page.getByRole('gridcell', { name: 'Doe, Jane' })).toBeVisible()
    })
    await step('4 a file that becomes UTF-8', async () => {
      await link('the old one').click()
      await expect(note).toContainText('1 row, 2 columns', { timeout: 15_000 })
      say('note', await note.textContent())
      expect(await note.textContent()).toMatch(/UTF-8/)
      await expect(page.getByText('binary — read-only')).toBeVisible()
      put('old.csv', 'drink,much\ncaf\u00e9,3\ntea,4\n')
      await expect(note).toHaveText('2 rows, 2 columns', { timeout: 15_000 })
      await expect(page.getByText('binary — read-only')).toHaveCount(0)
      await expect(page.getByRole('gridcell', { name: 'caf\u00e9' })).toBeVisible()
    })
    await step('5 a link whose address is not supported', async () => {
      const code = page.getByRole('button', { name: 'names.csv' }).filter({ has: page.locator('code') }).first()
      await expect(page.locator('a[href=""]')).toHaveCount(0)
      await code.click()
      await expect(note).toContainText('2 rows, 3 columns', { timeout: 15_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
