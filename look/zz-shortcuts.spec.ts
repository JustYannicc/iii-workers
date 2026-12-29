import path from 'node:path'
import { expect, test } from './context-tracking-stack'

// The built console on a real engine with session-manager and two chats. Which chat a pane shows is what the console
// itself keeps for it (`console:chat:pane-chats`); what is on the screen is in the pictures and in the log.
const out = process.env.LOOK_OUT as string
const sizes = { computer: { width: 1440, height: 1000 }, phone: { width: 412, height: 839 } }

for (const [size, viewport] of Object.entries(sizes)) {
  test(`the shortcuts on the icon, ${size}`, async ({ page, stack }) => {
    test.setTimeout(300_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await stack.create('Plan the workshop')
    const old = await stack.create('Tidy the photo folder')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    let pictures = 0
    const look = async (what: string, wait = 6000) => {
      await page.waitForTimeout(wait)
      await page.screenshot({ path: path.join(out, `${size}-${++pictures}-${what.replaceAll(' ', '-')}.png`) })
      const seen = await page.evaluate(() => ({
        address: location.search + location.hash,
        panes: Object.values(JSON.parse(sessionStorage.getItem('console:chat:pane-chats') ?? '{}')) as string[],
        words: document.body.innerText.replace(/\s+/g, ' ').slice(0, 400),
      }))
      console.log(`${size}, ${what}: ${JSON.stringify(seen)}`)
      return seen
    }
    const toTheOldChat = async () => {
      await page.setViewportSize(sizes.computer)
      await page.goto(stack.base)
      await page.getByRole('button', { name: 'open Tidy the photo folder', exact: true }).getByText('Tidy the photo folder', { exact: true }).click({ position: { x: 4, y: 4 } })
      await expect(page.getByText('Track this release.').last(), 'the old chat is open').toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(1500)
      await page.setViewportSize(viewport)
    }
    await toTheOldChat()
    expect.soft((await look('the old chat open', 500)).panes, 'and the pane keeps it').toContain(old)
    await page.reload()
    const reloaded = await look('reloaded')
    console.log(`${size}: after a reload the old chat is ${reloaded.panes.includes(old) ? 'BACK' : 'NOT BACK'}`)
    await toTheOldChat()
    await page.goto(stack.base)
    const plain = await look('opened plainly')
    console.log(`${size}: opened plainly the old chat is ${plain.panes.includes(old) ? 'BACK' : 'NOT BACK'}`)
    if (process.env.BACK) {
      expect.soft(reloaded.panes, 'after a reload the old chat is there').toContain(old)
      expect.soft(plain.panes, 'opened plainly the old chat is there').toContain(old)
    }

    // Again and again: whether the list or the layout is first differs.
    for (let round = 1; round <= 3; round++) {
      if (round > 1) await toTheOldChat()
      await page.goto(new URL('?open=new-chat', stack.base).href)
      const first = await look(`new chat ${round}`)
      expect.soft(first.address, 'the address is clean').not.toContain('open=')
      expect.soft(first.panes, `round ${round}: another chat than the old one`).not.toContain(old)
      await stack.create(`Something else ${round}`) // the list changes under it
      const later = await look(`new chat ${round} later`, 3000)
      expect.soft(later.panes, `round ${round}: and it stays`).toEqual(first.panes)
    }

    await page.goto(new URL('?open=search', stack.base).href)
    await expect.soft(palette).toBeVisible({ timeout: 15_000 })
    await expect.soft(palette.getByText('Plan the workshop')).toBeVisible()
    await expect.soft(palette.getByText('Tidy the photo folder')).toBeVisible()
    expect.soft((await look('search', 500)).address).not.toContain('open=')
    await page.reload()
    await page.waitForTimeout(4000)
    await expect.soft(palette, 'a reload does not ask again').toBeHidden()

    const manifest = await (await page.context().newCDPSession(page)).send('Page.getAppManifest')
    expect.soft(manifest.errors).toEqual([])
    for (const { icons } of JSON.parse(manifest.data ?? '{}').shortcuts) {
      const icon = await page.request.get(new URL(icons[0].src, manifest.url).href)
      expect.soft(icon.status()).toBe(200)
      expect.soft(icon.headers()['content-type']).toBe('image/png')
    }
    expect.soft(errors).toEqual([])
  })
}
