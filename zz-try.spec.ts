import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1280, height: 860 } })
test.setTimeout(120_000)

test('a picture sent before it is stored', async ({ page, stack }) => {
  mkdirSync(process.env.TRY_PICS as string, { recursive: true })
  const session_id = stack.ready.session.id
  // Every upload takes two seconds more, as a big file on a slow line does.
  let uploads = 0
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((frame) => {
      if (!frame.toString().includes('session::put-attachment')) return server.send(frame)
      uploads += 1
      setTimeout(() => server.send(frame), 2000)
    })
  })
  await openSession(page, stack)
  const composer = page.getByLabel('message composer')
  await composer.click()
  await page.keyboard.type('What is this? ')
  await composer.evaluate(async (editor) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 300
    canvas.getContext('2d')?.fillRect(0, 0, 200, 200)
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b as Blob), 'image/png'))
    const data = new DataTransfer()
    data.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    const target = editor.matches('[contenteditable="true"]') ? editor : (editor.querySelector('[contenteditable="true"]') ?? editor)
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('[data-attachment-node]')).toHaveCount(1)
  await expect.poll(() => uploads).toBe(1)
  await page.keyboard.press('Enter')

  type Block = { type: string; attachment_id?: string }
  let content: Block[] = []
  await expect
    .poll(
      async () => {
        const got = (await stack.invoke('session::messages', { session_id })) as { messages?: { message?: { role: string; content: Block[] } }[] }
        content = got.messages?.map((m) => m.message).filter((m) => m?.role === 'user').at(-1)?.content ?? []
        return content.filter((b) => b.type === 'file').length
      },
      { timeout: 25_000 },
    )
    .toBe(1)
  await page.waitForTimeout(3000)
  const id = content.find((b) => b.type === 'file')?.attachment_id
  const kept = (await stack.invoke('session::list-attachments', { session_id })) as { attachments: { attachment_id: string }[] }
  console.log('TRY uploads', uploads, 'sent', id, 'kept', JSON.stringify(kept.attachments.map((a) => a.attachment_id)))
  await page.screenshot({ path: `${process.env.TRY_PICS}/sent.png` })
  expect(uploads).toBe(Number(process.env.TRY_UPLOADS))
  // What the message points at is there, and nothing else.
  expect(kept.attachments.map((a) => a.attachment_id)).toEqual([id])
  expect(content.filter((b) => b.type === 'image').map((b) => b.attachment_id)).toEqual([id])
})
