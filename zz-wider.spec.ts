import { spawn } from 'node:child_process'
import { mkdirSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 820 }, actionTimeout: 15_000 })
test.setTimeout(600_000)

const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const HOME = '/home/ada'
type Json = Record<string, unknown>

test('more places for an icon, and a dropped one, in a running console', async ({ page, stack }) => {
  page.on('pageerror', (error) => console.log('TRY PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
  const call = async (id: string, payload: Json = {}) => (await stack.invoke(id, payload)) as Json
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--url', stack.ready.engine_url], { cwd: HOME, env: { ...process.env, HOME }, stdio: ['ignore', log, log] })
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).stack ?? error).slice(0, 1800))
      await picture(`failed-${failed.length}`).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }
  type Project = { id: string; name: string; icon?: Json }
  const projects = async () => (await call('harness::projects::list', { version: 2 })) as { projects: Project[]; icon_kinds?: string[] }
  const svg = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inside}</svg>`
  const put = (name: string, content: string | Buffer) => {
    mkdirSync(path.dirname(`${HOME}/${name}`), { recursive: true })
    writeFileSync(`${HOME}/${name}`, content)
  }
  /** A PNG a browser has painted. */
  const png = async (side: number, color: string) => {
    const url = await page.evaluate(([side, color]) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = side as number
      const paint = canvas.getContext('2d') as CanvasRenderingContext2D
      paint.fillStyle = color as string
      paint.fillRect(0, 0, side as number, side as number)
      paint.fillStyle = '#fff'
      paint.fillRect((side as number) / 4, (side as number) / 4, (side as number) / 2, (side as number) / 2)
      return canvas.toDataURL('image/png')
    }, [side, color] as const)
    return Buffer.from(url.split(',')[1], 'base64')
  }
  const bars = (color: string) => svg(`<g fill="${color}"><rect x="2" y="2" width="5" height="20"/><rect x="9.5" y="2" width="5" height="20"/><rect x="17" y="2" width="5" height="20"/></g>`)
  put('two-themes/README.md', '# Two themes\n\n<picture>\n<source media="(prefers-color-scheme: dark)" srcset="art/white.svg">\n<img alt="Two themes logo" src="art/black.svg">\n</picture>\n')
  put('two-themes/art/black.svg', bars('#000'))
  put('two-themes/art/white.svg', bars('#fff'))
  put('one-black/favicon.svg', svg('<path d="M12 2l10 18H2z" fill="#000"/>'))
  // It knows the theme by itself.
  put('own-dark/favicon.svg', svg('<style>path{fill:#000}@media (prefers-color-scheme: dark){path{fill:#fff}}</style><path d="M12 2l10 18H2z"/>'))
  for (const [density, side] of [['mdpi', 48], ['xhdpi', 96], ['xxxhdpi', 192]] as const) put(`phone-app/app/src/main/res/mipmap-${density}/ic_launcher.png`, await png(side, side === 192 ? '#0f766e' : '#b91c1c'))
  // The badge and the screenshot come first and don't count.
  put('readme-logo/README.md', '# Readme logo\n\n![build](docs/badge.svg) ![Screenshot](docs/screenshot.png)\n![Logo](docs/mark.svg)\n\n## Use\n')
  put('readme-logo/docs/badge.svg', svg('<rect width="24" height="24" fill="red"/>'))
  put('readme-logo/docs/screenshot.png', await png(256, '#b91c1c'))
  put('readme-logo/docs/mark.svg', svg('<circle cx="12" cy="12" r="11" fill="#7c3aed"/><circle cx="12" cy="12" r="5" fill="#fff"/>'))
  put('site/apps/web/public/manifest.webmanifest', JSON.stringify({ icons: [{ src: '/icon.svg', sizes: 'any' }] }))
  put('site/apps/web/public/icon.svg', svg('<rect x="1" y="1" width="22" height="22" rx="5" fill="#ea580c"/><path d="M7 12l4 4 6-8" stroke="#fff" stroke-width="3" fill="none"/>'))

  try {
    await expect.poll(() => call('shell::workspace::validate', { path: HOME }).then(() => true, () => false), { timeout: 60_000 }).toBe(true)
    const all: [string, string, string][] = [['Two themes', 'blue', 'two-themes'], ['Phone app', 'amber', 'phone-app'], ['Readme logo', 'orchid', 'readme-logo'], ['Site', 'titanium', 'site'], ['One black', 'teal', 'one-black'], ['Own dark', 'rose', 'own-dark'], ['Garden plans', 'matcha', 'garden']]
    for (const [name, color, folder] of all) {
      await call('harness::projects::create', { name, color, folders: [`${HOME}/${folder}`] })
      const id = (await projects()).projects.find((p) => p.name === name)?.id
      await call('session::ensure', { session_id: `c-${folder}`, title: `A chat in ${folder}`, metadata: { surface: 'console', title_manual: true, fs_scope: { root: `${HOME}/${folder}` }, project_id: id } })
    }
    await step('0 the right file for each', async () => {
      const paths: Json = {}
      for (const [, , folder] of all) {
        const from = Date.now()
        const got = await call('shell::workspace::icon', { folders: [`${HOME}/${folder}`] })
        paths[folder] = String(got.path ?? '').replace(`${HOME}/${folder}/`, '')
        say(folder, paths[folder], 'dark', Boolean(got.dark), Date.now() - from, 'ms')
      }
      expect(paths).toEqual({ 'two-themes': 'art/black.svg', 'phone-app': 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', 'readme-logo': 'docs/mark.svg', site: 'apps/web/public/icon.svg', 'one-black': 'favicon.svg', 'own-dark': 'favicon.svg', garden: '' })
    })
    await page.goto(stack.consoleUrl)
    await expect(page.getByRole('button', { name: 'open A chat in site', exact: true })).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(3_000)
    await step('1 light and dark', async () => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
        await page.waitForTimeout(600)
        await picture(`1-${theme}`)
        const seen = await page.locator('[data-project-icon="picture"] img:visible, img[data-project-icon="picture"]:visible').evaluateAll((all) => all.map((img) => (img as HTMLImageElement).src))
        const wanted = (color: string) => Buffer.from(bars(color)).toString('base64')
        expect(seen.some((src) => src.endsWith(wanted(theme === 'dark' ? '#fff' : '#000')))).toBe(true)
        expect(seen.some((src) => src.endsWith(wanted(theme === 'dark' ? '#000' : '#fff')))).toBe(false)
      }
      // The console's theme decides, whatever the computer has.
      const own = await page.locator('img[data-project-icon="picture"]:visible').evaluateAll((all) => all.map((img) => atob((img as HTMLImageElement).src.split(',')[1])).filter((svg) => svg.includes('<style>')))
      say('own dark', own)
      expect(own.length).toBeGreaterThan(0)
      for (const svg of own) expect(svg).toContain('path{fill:#000}path{fill:#fff}')
      // Only the black one, in both places it is drawn.
      const grounds = await page.locator('img[data-ground]').evaluateAll((all) => all.map((img) => [(img as HTMLImageElement).dataset.ground, getComputedStyle(img).backgroundColor]))
      say('grounds', grounds)
      expect(grounds.length).toBeGreaterThan(0)
      for (const [ground, color] of grounds) expect([ground, color]).toEqual(['light', 'rgb(255, 255, 255)'])
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    })
    const picker = page.getByRole('dialog', { name: 'Choose project icon' })
    await step('2 drop and paste a picture', async () => {
      await page.getByText('Garden plans', { exact: true }).first().hover()
      await page.getByRole('button', { name: 'more actions for project Garden plans' }).click()
      await page.getByRole('menuitem', { name: 'Edit project' }).click()
      await page.getByRole('button', { name: 'Choose icon' }).click()
      await picker.getByText('Picture', { exact: true }).click()
      await page.waitForTimeout(400)
      await picture('2-pane')
      const give = (kind: 'over' | 'drop' | 'beside' | 'paste', name: string, content: string) =>
        page.evaluate(([kind, name, content]) => {
          const files = new DataTransfer()
          files.items.add(new File([content], name, { type: 'image/svg+xml' }))
          if (kind === 'paste') {
            document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }))
            return
          }
          const pane = document.querySelector('input[aria-label="Picture file"]')?.parentElement as Element
          const at = kind === 'beside' ? document.body : pane
          for (const type of kind === 'over' ? ['dragenter', 'dragover'] : ['dragenter', 'dragover', 'drop']) at.dispatchEvent(new DragEvent(type, { dataTransfer: files, bubbles: true, cancelable: true }))
        }, [kind, name, content] as const)
      await give('over', 'a.svg', bars('#0369a1'))
      await expect(picker.getByText('Let go to use it')).toBeVisible()
      await picture('3-dragging')
      await give('drop', 'a.svg', bars('#0369a1'))
      await expect(picker.locator('img')).toBeVisible()
      await page.waitForTimeout(400)
      await picture('4-dropped')
      const dropped = await picker.locator('img').first().getAttribute('src')
      await give('paste', 'b.svg', bars('#be123c'))
      await expect.poll(() => picker.locator('img').first().getAttribute('src')).not.toBe(dropped)
      await picture('5-pasted')
      const address = page.url()
      await give('beside', 'c.svg', bars('#000'))
      expect(page.url()).toBe(address)
      await expect(picker).toBeVisible()
    })
    await step('3 on a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(600)
      await picture('6-phone-pane')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
