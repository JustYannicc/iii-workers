import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)
const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

/** A page with one line of text. */
function pdf(text: string): Buffer {
  const body = `BT /F1 24 Tf 60 700 Td (${text}) Tj ET`
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const at = parts.map((part, i) => { const from = out.length; out += `${i + 1} 0 obj\n${part}\nendobj\n`; return from })
  const xref = out.length
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
const notebook = (result: string) => JSON.stringify({
  nbformat: 4, nbformat_minor: 5, metadata: { language_info: { name: 'python' } },
  cells: [
    { id: 'a', cell_type: 'markdown', metadata: {}, source: '# Harvest\n\nHow many *apples*?' },
    { id: 'b', cell_type: 'code', metadata: {}, execution_count: 1, source: 'print(sum(trees))', outputs: [{ output_type: 'stream', name: 'stdout', text: result }] },
  ],
})

test('notebooks, Office files and a PDF open', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/orchard-'), 'orchard')
  const put = (file: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), content)
  }
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('sums.ipynb', notebook('twelve apples\n'))
  put('plan.docx', readFileSync(path.join(REPO, 'document/tests/fixtures/notes.docx')))
  put('bill.pdf', pdf('Forty two apples'))
  const failed: string[] = []
  let doc: ChildProcess | undefined
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await page.keyboard.press('Escape').catch(() => undefined)
    }
    await page.screenshot({ path: `${PICS}/docs-${name.replace(/\W+/g, '-').slice(0, 50)}.png` }).catch(() => undefined)
  }
  const session_id = stack.ready.session.id
  const call = async (id: string, payload: Record<string, unknown>) => {
    try { return (await stack.invoke(id, payload)) as Record<string, unknown> } catch (error) { return { error: String((error as Error).message ?? error) } }
  }
  const log = openSync(path.join(PICS, 'ide-docs.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, stdio: ['ignore', log, log] })
  try {
    for (let i = 0; i < 40; i++) {
      const got = await call('shell::exec', { command: 'pwd', args: [], cwd: shop })
      if (got.exit_code === 0) break
      if (i === 39) say('the shell never answered', got)
      await page.waitForTimeout(1_000)
    }
    await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } })
    const text = 'See [the sums](sums.ipynb), [the plan](plan.docx) and [the bill](bill.pdf).'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.locator('[data-message-role="assistant"]').last().getByRole('button', { name, exact: true }).first()
    const cells = page.getByRole('region', { name: 'Notebook' })
    await step('1 a notebook', async () => {
      await link('the sums').click()
      await expect(cells.getByRole('heading', { name: 'Harvest' })).toBeVisible({ timeout: 25_000 })
      await expect(cells.getByText('twelve apples')).toBeVisible()
    })
    await step('2 it is written again while it is open', async () => {
      put('sums.ipynb', notebook('thirteen apples\n'))
      await expect(cells.getByText('thirteen apples')).toBeVisible({ timeout: 20_000 })
      await expect(cells.getByText('twelve apples')).toHaveCount(0)
    })
    await step('3 a Word file without its worker says what is missing', async () => {
      await link('the plan').click()
      await expect(page.getByText(/document worker/i).first()).toBeVisible({ timeout: 25_000 })
      expect(await page.locator('body').innerText()).not.toContain('PK')
    })
    await step('4 a Word file with it', async () => {
      doc = spawn(path.join(BIN, 'document'), ['--url', stack.ready.engine_url], { cwd: shop, stdio: ['ignore', log, log] })
      const plan = page.getByRole('region', { name: 'plan.docx' })
      // The pane follows only a worker it brought itself; else it's asked again.
      for (let i = 0; i < 20 && !(await plan.isVisible()); i++) {
        const again = page.getByRole('button', { name: 'Try again' })
        if (await again.isVisible()) await again.click()
        await page.waitForTimeout(1_500)
      }
      await expect(plan).toBeVisible()
      say('the plan', (await plan.innerText()).slice(0, 300))
      expect((await plan.innerText()).trim().length).toBeGreaterThan(20)
    })
    await step('5 a PDF', async () => {
      await link('the bill').click()
      const show = page.getByRole('button', { name: 'Show PDF' })
      const elsewhere = page.getByRole('region', { name: 'Text of the PDF' })
      await expect(show.or(elsewhere).first()).toBeVisible({ timeout: 25_000 })
      say('this browser', (await show.isVisible()) ? 'asks' : 'shows the text')
      if (await show.isVisible()) {
        await show.click()
        await expect(page.locator('iframe.shui-pdf')).toBeVisible()
        await page.waitForTimeout(2_000)
      } else await expect(elsewhere).toContainText('Forty two apples')
    })
    expect(failed).toEqual([])
  } finally {
    doc?.kill()
    ide.kill()
  }
})
