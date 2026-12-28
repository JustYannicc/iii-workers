import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(300_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('files and paths named in a reply open', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('work/greet.txt', Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the greeting`).join('\n'))
  put('docs/flow.mmd', 'graph TD\n  Seed --> Plant\n  Plant --> Harvest\n  Harvest -->|some| Seed\n')
  put('docs/empty.mmd', '')
  put('data/orders.csv', 'fruit,price\napple,1.50\npear,2\n')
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
    say('folder', await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } }))
    const text = [
      'One thing to fix before this goes in.', '',
      `- The greeting has no name — ${shop}/work/greet.txt:12-15`,
      '  It says only "hi". Say whom it greets.',
      `- Compiler: ${shop}/work/greet.txt:20:3: error, and (${shop}/work/greet.txt:1-1).`,
      '- No link: src/__tests__/unit/a.test.ts:12, packages/<name>/src/a.ts:3, https://example.com/w/a.ts:12', '',
      'Files: `data/orders.csv`, `docs/flow.mmd`, `docs/empty.mmd`, `.bashrc`. Code: `d3.csv`, `editor.doc`, `.csv`.',
    ].join('\n')
    say('reply', await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } }))
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()

    await step('1 the reply', async () => {
      await expect(link('greet.txt:12-15')).toBeVisible({ timeout: 30_000 })
      expect(await link('greet.txt:12-15').getAttribute('title')).toContain(`${shop}/work/greet.txt:12-15`)
      await expect(link('greet.txt:20')).toBeVisible()
      await expect(link('greet.txt:1')).toBeVisible()
      const titles = await page.locator('button[title^="open "]').evaluateAll((all) => all.map((b) => [b.textContent, b.getAttribute('title')]))
      say('links', titles)
      expect(titles.map(([label]) => label)).toEqual(['greet.txt:12-15', 'greet.txt:20', 'greet.txt:1', 'data/orders.csv', 'docs/flow.mmd', 'docs/empty.mmd', '.bashrc'])
      await link('greet.txt:12-15').hover()
    })
    await step('2 the path opens the file at its line', async () => {
      await link('greet.txt:12-15').click()
      await expect(page.getByText('line 12 of the greeting').first()).toBeVisible({ timeout: 30_000 })
      say('line 1 in view', await page.getByText('line 1 of the greeting').first().isVisible().catch(() => false))
    })
    await step('3 a Mermaid file opens as its diagram', async () => {
      await link('docs/flow.mmd').click()
      const drawing = page.locator('.shui-markdown-preview [data-mermaid-diagram] img').first()
      await expect(drawing).toBeVisible({ timeout: 30_000 })
      const size = await drawing.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])
      say('drawing', size)
      expect(size[0]).toBeGreaterThan(20)
    })
    await step('4 an empty one says so', async () => {
      await link('docs/empty.mmd').click()
      await expect(page.getByText('This diagram is empty')).toBeVisible({ timeout: 30_000 })
      await page.getByRole('button', { name: 'Show source' }).last().click()
      await expect(page.getByText('This diagram is empty')).toBeHidden()
    })
    await step('5 a table opens', async () => {
      await link('data/orders.csv').click()
      await expect(page.getByText('2 rows, 2 columns').first()).toBeVisible({ timeout: 30_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
