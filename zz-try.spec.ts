import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1280, height: 860 } })
test.setTimeout(120_000)

const PICS = process.env.TRY_PICS as string

test('attached pictures in a running console', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const session_id = stack.ready.session.id
  await openSession(page, stack)

  // A wide screenshot with small text, and a WebP that calls itself a PNG.
  const made = await page.evaluate(async () => {
    const draw = (width: number, height: number, mime: string) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const c = canvas.getContext('2d') as CanvasRenderingContext2D
      c.fillStyle = '#101418'
      c.fillRect(0, 0, width, height)
      c.fillStyle = '#d7dde3'
      c.font = '22px monospace'
      for (let y = 40; y < height; y += 34) {
        c.fillText(`line ${y / 34 | 0}  const total = items.reduce((sum, item) => sum + item.price, 0)`, 40, y)
      }
      return canvas.toDataURL(mime).split(',')[1]
    }
    return { wide: draw(4000, 2250, 'image/png'), webp: draw(800, 500, 'image/webp') }
  })
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(64)])
  const input = page.locator('input[type="file"]').first()
  await input.setInputFiles([{ name: 'IMG_1042.HEIC', mimeType: '', buffer: heic }])
  await expect(page.locator('[data-attach-notice]')).toContainText('HEIC', { timeout: 10_000 })
  await page.screenshot({ path: `${PICS}/1-heic-said-at-once.png` })

  await input.setInputFiles([
    { name: 'wide.png', mimeType: 'image/png', buffer: Buffer.from(made.wide, 'base64') },
    { name: 'really-webp.png', mimeType: 'image/png', buffer: Buffer.from(made.webp, 'base64') },
    { name: 'damaged.png', mimeType: 'image/png', buffer: Buffer.from('<html>not a picture</html>') },
  ])
  const composer = page.getByLabel('message composer')
  await composer.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' What do these show?')
  await page.screenshot({ path: `${PICS}/2-attached.png` })
  await page.keyboard.press('Enter')

  type Block = { type: string; mime?: string; data?: string; text?: string }
  let content: Block[] = []
  await expect.poll(async () => {
    const got = (await stack.invoke('session::messages', { session_id })) as { messages?: { message?: { role: string; content: Block[] } }[] }
    content = got.messages?.map((m) => m.message).filter((m) => m?.role === 'user').at(-1)?.content ?? []
    return content.filter((b) => b.type === 'image').length
  }, { timeout: 25_000 }).toBe(2)
  await page.screenshot({ path: `${PICS}/3-sent.png` })
  const images = content.filter((b) => b.type === 'image').map((b) => {
    const bytes = Buffer.from(b.data ?? '', 'base64')
    writeFileSync(`${PICS}/sent-${b.mime?.split('/')[1]}.${b.mime?.split('/')[1]}`, bytes)
    return { mime: b.mime, bytes: bytes.length, png: bytes[0] === 0x89 ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : null, start: bytes.subarray(0, 12).toString('latin1') }
  })
  console.log('TRY sent', JSON.stringify(images))
  console.log('TRY told the agent', JSON.stringify(content.filter((b) => b.text?.includes('error=')).map((b) => b.text)))
  expect(images[0]).toMatchObject({ mime: 'image/png', png: [2576, 1449] })
  expect(images[1].mime).toBe('image/webp')
  expect(images[1].start).toContain('WEBP')
  await expect(page.getByText('could not read damaged.png')).toBeVisible()

  // The harness's own notice, in the shape it writes it: here only its look.
  await stack.invoke('session::append', { session_id, entry_id: 'e_try_pictures_left_out', custom: { custom_type: 'notice', data: {
    reason: 'pictures-left-out', tone: 'warn', model: 'claude-opus-5-6', provider: 'anthropic', pictures: ['0'],
    message: 'One picture was left out: anthropic could not read it. The rest was sent.' } } })
  await expect(page.getByText('One picture was left out')).toBeVisible({ timeout: 10_000 })
  await page.screenshot({ path: `${PICS}/4-left-out.png` })
})
