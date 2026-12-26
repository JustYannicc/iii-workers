import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
const PICS = process.env.TRY_PICS as string
const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))

test('the board\'s tree while agents work', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const dir = mkdtempSync('/tmp/tree-')
  const log = openSync(path.join(PICS, 'kanban.log'), 'a')
  const kanban = spawn(path.join(process.env.TRY_BIN as string, 'kanban'), ['--url', stack.ready.engine_url], { cwd: dir, stdio: ['ignore', log, log] })
  try {
    // What the tree is sent, by its handler, and how often it reads the sessions again.
    const sent = new Map<string, { times: number; bytes: number }>()
    let reads = 0
    page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
      const frame = String(payload)
      const handler = /iii::kanban-ui::(\w+)-\d+/.exec(frame.slice(0, 2_000))?.[1]
      if (handler && frame.includes('"invokefunction"')) { const was = sent.get(handler) ?? { times: 0, bytes: 0 }; sent.set(handler, { times: was.times + 1, bytes: was.bytes + Buffer.byteLength(frame) }) }
    }))
    page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => { const f = String(payload); if (f.includes('"session::list"') && f.includes('"automation"') && f.includes('"invokefunction"')) reads += 1 }))
    await expect.poll(async () => stack.invoke('kanban::ticket::create', { title: 'Water the beans' }).then(() => 'ok', (e) => String((e as Error).message ?? JSON.stringify(e)).slice(0, 200)), { timeout: 20_000, intervals: [500] }).toBe('ok')
    await openSession(page, stack)
    await page.keyboard.press('Control+k')
    await page.keyboard.type('Kanban')
    await page.getByRole('dialog').getByText('Kanban', { exact: true }).first().click()
    await page.getByRole('tab', { name: 'Tree' }).click()
    await expect(page.getByRole('toolbar', { name: 'Tree controls' })).toBeVisible()
    await page.waitForTimeout(2_500)
    await page.screenshot({ path: `${PICS}/1-tree.png` })
    const look = async (what: string, run: () => Promise<unknown>) => {
      sent.clear(); const before = reads
      await run(); await page.waitForTimeout(2_500)
      say(what, Object.fromEntries(sent), 'reads', reads - before)
      return { reads: reads - before, all: [...sent.values()].reduce((n, s) => n + s.bytes, 0), prompts: sent.get('prompts')?.times ?? 0 }
    }
    const { session_id } = (await stack.invoke('session::create', { title: 'An agent' })) as { session_id: string }
    await page.waitForTimeout(2_000)
    const tool = await look('a tool result of 50 kB:', () => stack.invoke('session::append', { session_id, message: { role: 'function_result', function_call_id: 'c1', function_id: 'shell::exec', content: [{ type: 'text', text: 'x'.repeat(50_000) }], details: null, is_error: false, timestamp: Date.now() } }))
    const prompt = await look('a prompt:', () => stack.invoke('session::append', { session_id, message: { role: 'user', content: [{ type: 'text', text: 'Water them' }], timestamp: Date.now() } }))
    const status = await look('a new status:', () => stack.invoke('session::set-status', { session_id, status: 'working' }))
    expect(tool.reads).toBeGreaterThan(0)
    expect(prompt.reads).toBeGreaterThan(0)
    expect(status.reads).toBeGreaterThan(0)
    say('prompts heard:', prompt.prompts, 'bytes for the tool result:', tool.all)
    await page.screenshot({ path: `${PICS}/2-after.png` })
  } finally { kanban.kill('SIGTERM') }
})
