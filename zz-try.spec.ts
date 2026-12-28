import { mkdirSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1280, height: 860 } })
test.setTimeout(120_000)

const PICS = process.env.TRY_PICS as string

test('two screenshots inside one sentence', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const session_id = stack.ready.session.id
  await openSession(page, stack)
  const composer = page.getByLabel('message composer')

  // Both are called image.png, as every pasted screenshot is.
  const paste = (title: string, colour: string) =>
    composer.evaluate(
      async (editor, [title, colour]) => {
        const canvas = document.createElement('canvas')
        canvas.width = 900
        canvas.height = 560
        const c = canvas.getContext('2d') as CanvasRenderingContext2D
        c.fillStyle = '#ffffff'
        c.fillRect(0, 0, 900, 560)
        c.fillStyle = colour
        c.fillRect(0, 0, 900, 90)
        c.fillRect(300, 380, 300, 64)
        c.fillStyle = '#ffffff'
        c.font = 'bold 36px sans-serif'
        c.fillText(title, 40, 58)
        c.fillText('Sign in', 388, 424)
        const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b as Blob), 'image/png'))
        const data = new DataTransfer()
        data.items.add(new File([blob], 'image.png', { type: 'image/png' }))
        const target = editor.matches('[contenteditable="true"]') ? editor : (editor.querySelector('[contenteditable="true"]') ?? editor)
        target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      },
      [title, colour],
    )
  const chips = page.locator('[data-attachment-node]')

  await composer.click()
  await page.keyboard.type('Make ')
  await paste('The old page', '#b3261e')
  await expect(chips).toHaveCount(1)
  await page.keyboard.type('look like ')
  await paste('Our new page', '#1746e8')
  await expect(chips).toHaveCount(2)
  await expect(chips.nth(0)).toHaveText('image.png')
  await expect(chips.nth(1)).toHaveText('image-2.png')
  await page.screenshot({ path: `${PICS}/1-before-sending.png` })
  await page.keyboard.press('Enter')

  type Block = { type: string; text?: string; data?: string; attachment_id?: string; name?: string }
  let content: Block[] = []
  await expect
    .poll(
      async () => {
        const got = (await stack.invoke('session::messages', { session_id })) as { messages?: { message?: { role: string; content: Block[] } }[] }
        content = got.messages?.map((m) => m.message).filter((m) => m?.role === 'user').at(-1)?.content ?? []
        return content.filter((b) => b.type === 'image').length
      },
      { timeout: 25_000 },
    )
    .toBe(2)
  console.log('TRY sent', JSON.stringify(content.map((b) => b.text ?? [b.type, b.attachment_id])))
  expect(content.map((b) => b.type)).toEqual(['text', 'file', 'image', 'file', 'image'])
  // The place is in the words, as the iii app writes it.
  expect(content[0].text).toBe(`Make @attachment(id="${content[1].attachment_id}") look like @attachment(id="${content[3].attachment_id}")`)
  expect(content[1].attachment_id).toBe(content[2].attachment_id)
  expect(content[3].attachment_id).toBe(content[4].attachment_id)
  expect([content[1].name, content[3].name]).toEqual(['image.png', 'image-2.png'])
  // The red one stands first.
  const top = await page.evaluate(async (data) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const canvas = document.createElement('canvas')
    const c = canvas.getContext('2d') as CanvasRenderingContext2D
    c.drawImage(image, 0, 0)
    return [...c.getImageData(5, 5, 1, 1).data]
  }, content[2].data as string)
  expect(top.slice(0, 3)).toEqual([0xb3, 0x26, 0x1e])

  const sent = page.locator('[data-message-role="user"]').last()
  const sentence = async () => ((await sent.locator('p').first().textContent()) ?? '').replace(/\s+/g, ' ').trim()
  await expect.poll(sentence, { timeout: 10_000 }).toBe('Make image.png look like image-2.png')
  await page.screenshot({ path: `${PICS}/2-after-sending.png` })

  // The console starts with an empty new chat, so the chat is opened again.
  await page.reload()
  await openSession(page, stack)
  await expect.poll(sentence, { timeout: 20_000 }).toBe('Make image.png look like image-2.png')
  await page.screenshot({ path: `${PICS}/3-after-a-reload.png` })
  // A message from before the marks, with the places in the order of its blocks.
  const old = [{ type: 'text', text: 'Make ' }, content[1], { type: 'text', text: ' look like ' }, content[3], { type: 'text', text: ' again' }]
  await stack.invoke('session::append', { session_id, entry_id: 'e_idem_old-1', message: { role: 'user', timestamp: Date.now(), content: old } })
  await page.reload()
  await openSession(page, stack)
  await expect.poll(sentence, { timeout: 20_000 }).toBe('Make image.png look like image-2.png again')
  await page.screenshot({ path: `${PICS}/5-an-old-message.png` })
  await sent.getByText('image.png', { exact: true }).click()
  await expect(page.getByRole('dialog').locator('img').first()).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${PICS}/4-one-tap.png` })
})
