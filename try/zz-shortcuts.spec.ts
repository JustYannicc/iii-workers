import { mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { devices, expect, test } from '@playwright/test'
import { type ColdStartStack, startColdStartStack } from './cold-start-stack'

// The built console, served by the real `ade` on a real engine, at a Pixel's size.
const out = process.env.LOOK_OUT as string
let stack: ColdStartStack
test.beforeAll(async () => {
  stack = await startColdStartStack({
    engineBin: process.env.III_ENGINE_BIN as string,
    adeBin: process.env.COLD_START_ADE_BIN as string,
    logDir: path.join(out, 'logs'),
  })
})
test.afterAll(async () => stack?.stop())

for (const [name, query] of [['plain', ''], ['new-chat', '?open=new-chat'], ['search', '?open=search']] as const) {
  test(`opened by ${name}`, async ({ playwright, launchOptions }) => {
    const profile = await mkdtemp(path.join(stack.dir, 'profile-'))
    const context = await playwright.chromium.launchPersistentContext(profile, { ...launchOptions, ...devices['Pixel 7'] })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const address = new URL(query, stack.url)
    await page.goto(address.href)
    await page.waitForTimeout(11_000)
    await page.screenshot({ path: path.join(out, `${name}.png`) })
    const seen = await page.evaluate(() => ({
      address: location.search,
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => d.getAttribute('aria-label') ?? d.textContent?.slice(0, 60)),
      typed: [...document.querySelectorAll('[role=dialog] input')].map((i) => (i as HTMLInputElement).value),
      boxes: [...document.querySelectorAll('[contenteditable=true]')].filter((b) => b.checkVisibility()).length,
      words: document.body.innerText.replace(/\s+/g, ' ').slice(0, 700),
    }))
    console.log(name, JSON.stringify(seen))
    expect.soft(errors).toEqual([])
    expect.soft(seen.address).toBe('')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    if (name === 'search') {
      await expect.soft(palette).toBeVisible()
      await expect.soft(palette.getByRole('textbox')).toHaveValue(/^@/)
    } else await expect.soft(palette).toHaveCount(0)
    if (name === 'new-chat') expect.soft(seen.boxes).toBeGreaterThan(0)
    if (name === 'plain') {
      const cdp = await context.newCDPSession(page)
      const manifest = await cdp.send('Page.getAppManifest')
      console.log('manifest', JSON.stringify({ errors: manifest.errors, shortcuts: JSON.parse(manifest.data ?? '{}').shortcuts }))
      expect.soft(manifest.errors).toEqual([])
      for (const { icons } of JSON.parse(manifest.data ?? '{}').shortcuts) {
        const icon = await page.request.get(new URL(icons[0].src, manifest.url).href)
        expect.soft(icon.status()).toBe(200)
        expect.soft(icon.headers()['content-type']).toBe('image/png')
      }
    } else {
      await page.reload()
      await page.waitForTimeout(4000)
      await expect.soft(palette).toHaveCount(0)
    }
    await context.close()
  })
}
