import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('several files fit a link', async ({ page, stack }) => {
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
  put('.git/HEAD', 'ref: refs/heads/main\n')
  // The chat's folder by another path.
  const lane = path.join(path.dirname(shop), 'lane')
  symlinkSync(shop, lane)
  put('packages/api/gate.ts', '// the gate of the api\n')
  put('packages/web/gate.ts', '// the gate of the web\n')
  put('src/both.ts', '// both, in the garden\n')
  there('src/both.ts', '// both, in the orchard\n')
  there('.git/HEAD', 'ref: refs/heads/main\n')
  there('plan.md', 'the plan of the orchard\n')
  put('beds/plan.md', 'the plan of the garden\n')
  put('packages/api/latch.ts', '// the latch\n')
  put('packages/storefront/src/components/greenhouse/settings/harvest.config.ts', '// store\n')
  put('packages/warehouse/src/components/greenhouse/settings/harvest.config.ts', '// warehouse\n')
  for (let i = 1; i <= 9; i++) there(`rows/${i}/crate.ts`, `// crate ${i}\n`)
  for (let i = 1; i <= 11; i++) put(`packages/web/src/features/greenhouse-${i}/index.ts`, `// greenhouse ${i}\n`)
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
    const said = (content: unknown[], stop_reason: string) => call('session::append', { session_id, message: { role: 'assistant', content, stop_reason, model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    const ran = async (id: string, args: Record<string, unknown>) => {
      say('call', await said([{ type: 'function_call', id, function_id: 'shell::exec', arguments: args }], 'function_call'))
      say('result', await call('session::append', { session_id, message: { role: 'function_result', function_call_id: id, function_id: 'shell::exec', content: [{ type: 'text', text: 'done' }], is_error: false, timestamp: Date.now() } }))
    }
    await ran('call-a', { command: `cd ${other}/deep && ls` })
    await ran('call-b', { command: 'ls', args: [], cwd: path.join(lane, 'packages/api') })
    await ran('call-c', { command: `cd ${path.join(path.dirname(shop), 'gone')} && ls` })
    await ran('call-d', { command: 'date' })
    await said([{ type: 'text', text: 'I fixed [the press](src/press.ts:12). The check is in `gate.ts`, the recipe in `cider.md`. `src/both.ts` stays, the `plan.md` too, `latch.ts` is new, `index.ts` as well, `harvest.config.ts` is set, `crate.ts` full, and `gone.ts` is no more.' }], 'end')
    const page1 = await call('session::messages-tail', { session_id })
    say('left out', JSON.stringify(page1).split('"elided":true').length - 1)
    const asked: string[] = []
    page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => { if (String(payload).includes('session::messages-range')) asked.push('range') }))
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const menu = page.getByRole('menu', { name: 'Files this link can mean' })
    const rows = menu.getByRole('menuitem')
    const reply = page.getByText('The check is in').first()
    const size = async () => JSON.stringify(await reply.boundingBox())
    let before = ''
    await step('1 the menu at the link', async () => {
      before = await size()
      await link('plan.md').click()
      await expect(rows).toHaveCount(2, { timeout: 15_000 })
      say('rows', await rows.allTextContents())
      const [at, box] = [await link('plan.md').boundingBox(), await menu.boundingBox()]
      say('link and menu', at, box)
      expect(Math.abs((box?.x ?? 0) - (at?.x ?? 999))).toBeLessThan(40)
      expect(await size()).toBe(before)
      await expect(page.getByRole('alert').filter({ hasText: 'Several' })).toHaveCount(0)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/1-menu.png` })
    })
    await step('2 Escape closes it and the link has the keyboard', async () => {
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await expect(link('plan.md')).toBeFocused()
      expect(await size()).toBe(before)
      await expect(page.getByText('the plan of the')).toHaveCount(0)
    })
    await step('3 Enter, arrow keys, Enter', async () => {
      await page.keyboard.press('Enter')
      await expect(rows).toHaveCount(2)
      for (let i = 0; i < 4 && !(await rows.nth(1).evaluate((row) => row === document.activeElement)); i++) await page.keyboard.press('ArrowDown')
      await expect(rows.nth(1)).toBeFocused()
      await page.screenshot({ path: `${PICS}/3-keys.png` })
      await page.keyboard.press('Enter')
      await expect(page.getByText('the plan of the garden').first()).toBeVisible({ timeout: 10_000 })
      await expect(menu).toHaveCount(0)
    })
    await step('4 a click opens the other one', async () => {
      await link('plan.md').click()
      await rows.first().click()
      await expect(page.getByText('the plan of the orchard').first()).toBeVisible({ timeout: 10_000 })
    })
    await step('5 more than eight', async () => {
      await link('index.ts').click()
      await expect(rows).toHaveCount(9, { timeout: 15_000 })
      say('rows', await rows.allTextContents())
      expect((await rows.allTextContents()).slice(0, 8).map((row) => row.replace(/.*greenhouse-/, ''))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/5-many.png` })
      await page.keyboard.press('Escape')
    })
    await step('5b more leads to the search', async () => {
      await link('index.ts').click()
      await rows.last().click()
      const search = page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first()
      await expect(search).toBeFocused({ timeout: 10_000 })
      say('search', await search.inputValue())
      await expect(page.getByRole('dialog').getByText('greenhouse-11').first()).toBeVisible({ timeout: 15_000 })
      await expect(search).toBeFocused()
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/5b-search.png` })
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(link('index.ts')).toBeFocused()
    })
    await step('5c the keyboard is back at the link after that', async () => {
      await link('index.ts').click()
      await expect(rows).toHaveCount(9)
      await page.keyboard.press('Escape')
      await expect(link('index.ts')).toBeFocused()
    })
    await step('5d more of them only in the other checkout', async () => {
      await link('crate.ts').click()
      await expect(rows).toHaveCount(8, { timeout: 15_000 })
      await expect(menu.getByText('More files may fit', { exact: true })).toBeVisible()
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/5d-elsewhere.png` })
      await page.keyboard.press('Escape')
    })
    await step('5e one that fits, in the other checkout', async () => {
      await link('the press').click()
      await expect(page.getByText('// press line 12').first()).toBeVisible({ timeout: 10_000 })
      await link('cider.md').click()
      await expect(page.getByText('cider in the orchard').first()).toBeVisible({ timeout: 10_000 })
      await link('src/both.ts').click()
      await expect(page.getByText('// both, in the garden').first()).toBeVisible({ timeout: 10_000 })
      await expect(menu).toHaveCount(0)
    })
    await step('6 in dark mode', async () => {
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.waitForTimeout(1_500)
      await link('gate.ts').click()
      await expect(rows).toHaveCount(2)
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${PICS}/dark.png` })
      await page.keyboard.press('Escape')
      await page.emulateMedia({ colorScheme: 'light' })
      await page.waitForTimeout(1_000)
    })
    await step('7 on a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(800)
      await link('index.ts').click()
      await expect(rows).toHaveCount(9)
      await page.waitForTimeout(400)
      const box = await menu.boundingBox()
      say('phone', box)
      expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 999) <= 390).toBe(true)
      await page.screenshot({ path: `${PICS}/7-phone.png` })
      await page.keyboard.press('Escape')
    })
    await step('8 a long folder on a phone', async () => {
      await link('harvest.config.ts').click()
      await expect(rows).toHaveCount(2)
      await page.waitForTimeout(400)
      say('rows', await rows.allTextContents())
      const box = await menu.boundingBox()
      expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390)
      await page.screenshot({ path: `${PICS}/8-long.png` })
      await page.keyboard.press('Escape')
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
