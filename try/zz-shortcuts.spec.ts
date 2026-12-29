import path from 'node:path'
import { expect, test } from './context-tracking-stack'

// The built console on a real engine with session-manager, two chats in it, at a phone's size.
const out = process.env.LOOK_OUT as string
const phone = { width: 412, height: 839 }
const SAID = 'Track this release.'

test('the shortcuts on the icon', async ({ page, stack }) => {
  test.setTimeout(240_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await stack.create('Plan the workshop')
  await stack.create('Tidy the photo folder')
  await stack.open(page, 'Tidy the photo folder')
  await page.setViewportSize(phone)
  const said = page.getByText(SAID).last()
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  const address = () => page.evaluate(() => location.search)

  await page.goto(stack.base)
  await expect(said, 'without a shortcut the last chat comes back').toBeVisible({ timeout: 20_000 })
  await page.screenshot({ path: path.join(out, '1-plain.png') })

  // Again and again: whether the list or the layout is first differs.
  for (let round = 1; round <= 5; round++) {
    await page.goto(stack.base)
    await expect(said).toBeVisible({ timeout: 20_000 })
    await page.goto(new URL('?open=new-chat', stack.base).href)
    await expect.poll(address, { timeout: 15_000 }).toBe('')
    await expect(said, `round ${round}: a new chat`).toBeHidden()
    if (round === 1) await stack.create('Something else') // the list changes under it
    await page.waitForTimeout(3000)
    await expect(said, `round ${round}: and it stays`).toBeHidden()
    if (round === 1) await page.screenshot({ path: path.join(out, '2-new-chat.png') })
    // Back to the old chat for the next round.
    await stack.open(page, 'Tidy the photo folder')
    await page.setViewportSize(phone)
  }

  await page.goto(new URL('?open=search', stack.base).href)
  await expect(palette).toBeVisible({ timeout: 15_000 })
  await expect(palette.getByText('Plan the workshop')).toBeVisible()
  await expect(palette.getByText('Tidy the photo folder')).toBeVisible()
  expect(await address()).toBe('')
  await page.screenshot({ path: path.join(out, '3-search.png') })
  await page.reload()
  await page.waitForTimeout(4000)
  await expect(palette, 'a reload does not ask again').toBeHidden()

  const cdp = await page.context().newCDPSession(page)
  const manifest = await cdp.send('Page.getAppManifest')
  expect(manifest.errors).toEqual([])
  for (const { icons } of JSON.parse(manifest.data ?? '{}').shortcuts) {
    const icon = await page.request.get(new URL(icons[0].src, manifest.url).href)
    expect(icon.status()).toBe(200)
    expect(icon.headers()['content-type']).toBe('image/png')
  }
  expect(errors).toEqual([])
})
