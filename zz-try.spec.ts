import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' })
test.setTimeout(900_000)
const PICS = process.env.TRY_PICS as string
const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))

const TEXT = [
  '## Pears in the garden',
  'The garden has a red gate, a stone path and an old pear tree that somebody planted a long time ago. The pears are ripe in September, and most of them fall within a week.',
  '```ts\nimport { pears } from "./garden"\n\nexport async function ripe(limit = 12) {\n  const all = await pears({ colour: "green", limit })\n  return all.filter((pear) => pear.days > 3).length\n}\n```',
  '| Fruit | Count | Where |\n| --- | --- | --- |\n| Pears | 35 | by the gate |\n| Apples | 12 | behind the shed |\n| Plums | 80 | along the wall |',
  'Pick the green ones first and keep them cool. The rest can wait until the weekend, when there are more hands to help and the baskets are back.',
].join('\n\n')

test('menus the page shines through', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 200)))
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try { await run(); say('OK', name) } catch (error) {
      failed.push(name); say('FAILED', name, String((error as Error).message).slice(0, 700))
      await page.screenshot({ path: `${PICS}/failed-${failed.length}.png` }).catch(() => undefined)
    }
  }
  const choose = (prefs: object) => page.evaluate((prefs) => {
    const text = JSON.stringify(prefs)
    localStorage.setItem('iii-appearance', text)
    window.dispatchEvent(new CustomEvent('iii:appearance', { detail: text }))
  }, prefs)
  const menu = page.locator('.glass[data-open]').last()
  const look = () => menu.evaluate((el) => { const c = getComputedStyle(el); return { slot: el.getAttribute('data-slot'), background: c.backgroundColor, filter: c.backdropFilter } })

  await openSession(page, stack)
  const completed = stack.waitForTurnCompleted()
  await stack.send(); await completed
  say('append', await stack.invoke('session::append', { session_id: stack.ready.session.id, message: {
    role: 'assistant', stop_reason: 'end', model: stack.ready.model.id, provider: stack.ready.model.provider, timestamp: Date.now(), error_message: null, usage: null,
    content: [{ type: 'text', text: `${TEXT}\n\n${TEXT}` }],
  } }).catch((error: unknown) => String(error)))
  await page.waitForTimeout(3_000)

  // Every menu of the console's own around the composer and in the chat's header.
  let best: { index: number; area: number } | null = null
  const buttons = page.locator('[data-chat-session-id] [aria-haspopup]:visible')
  await step('every menu near the chat lets the page through', async () => {
    await choose({ menuOpacity: 40 })
    const count = await buttons.count()
    say('buttons with a menu', count)
    for (let index = 0; index < count; index += 1) {
      const button = buttons.nth(index)
      const name = ((await button.getAttribute('aria-label')) ?? (await button.textContent()) ?? '').trim().slice(0, 40)
      await button.click({ timeout: 4_000 }).catch(() => undefined)
      await page.waitForTimeout(700)
      if (await page.locator('.glass[data-open]').count()) {
        const box = await menu.boundingBox()
        const seen = await look()
        say('menu', name, seen, box)
        expect(seen.background, name).toMatch(/0\.50[0-9]*\)|50\.[0-9]+%\)/)
        const area = (box?.width ?? 0) * (box?.height ?? 0)
        if (!best || area > best.area) best = { index, area }
      } else say('no marked menu', name)
      await page.keyboard.press('Escape'); await page.waitForTimeout(400)
      await page.keyboard.press('Escape'); await page.waitForTimeout(200)
    }
    expect(best).not.toBeNull()
  })
  const open = async () => {
    for (let tries = 0; tries < 4 && !(await page.locator('.glass[data-open]').count()); tries += 1) {
      await buttons.nth(best?.index ?? 0).click({ timeout: 4_000 }).catch(() => undefined)
      await page.waitForTimeout(800)
    }
    const box = await menu.boundingBox()
    if (!box) throw new Error('no menu')
    return box
  }
  const lab: Page = await page.context().newPage()
  await page.bringToFront()

  /** Contrast of the menu's texts on every pixel of its empty surface. */
  const measure = async (box: { x: number; y: number; width: number; height: number }) => {
    const png = await page.screenshot({ clip: { x: box.x + 8, y: box.y + 8, width: box.width - 16, height: box.height - 16 } })
    const inks = await page.evaluate(() => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const s = getComputedStyle(document.documentElement)
      return ['--foreground', '--muted-foreground'].map((name) => { c.fillStyle = s.getPropertyValue(name); c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3) })
    })
    return lab.evaluate(async ([data, inks]) => {
      const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode()
      const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      c.drawImage(img, 0, 0)
      const px = c.getImageData(0, 0, img.width, img.height).data
      const line = (v: number) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
      const lum = (r: number, g: number, b: number) => 0.2126 * line(r) + 0.7152 * line(g) + 0.0722 * line(b)
      let sum = 0
      for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2]
      return { mean: sum / (px.length / 4) / 3, inks: (inks as number[][]).map((ink) => {
        const a = lum(ink[0], ink[1], ink[2]); let low = 99; let under = 0; let n = 0
        for (let i = 0; i < px.length; i += 8) { const b = lum(px[i], px[i + 1], px[i + 2]); const k = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); if (k < low) low = k; if (k < 4.5) under += 1; n += 1 }
        return { low, under: (100 * under) / n }
      }) }
    }, [png.toString('base64'), inks] as const)
  }

  for (const scheme of ['dark', 'light'] as const) {
    await step(`${scheme}: pictures and readability`, async () => {
      await page.emulateMedia({ colorScheme: scheme }); await page.waitForTimeout(600)
      const box = await open()
      const crop = { x: Math.max(0, box.x - 60), y: Math.max(0, box.y - 60), width: Math.min(box.width + 120, 1280 - Math.max(0, box.x - 60)), height: Math.min(box.height + 90, 800 - Math.max(0, box.y - 60)) }
      for (const menuOpacity of [100, 80, 60, 40]) { await choose({ menuOpacity }); await page.waitForTimeout(500); await page.screenshot({ path: `${PICS}/${scheme}-${menuOpacity}.png`, clip: crop }) }
      for (const behind of ['chat', 'picture']) {
        if (behind === 'picture') await page.evaluate(([b, dark]) => {
          const d = document.createElement('div'); d.id = 'n39-picture'
          d.style.cssText = `position:fixed;left:${b.x + b.width / 4}px;top:${b.y + b.height / 4}px;width:${b.width / 2}px;height:${b.height / 2}px;background:${dark ? '#fff' : '#000'};z-index:40`
          document.body.append(d)
        }, [box, scheme === 'dark'] as const)
        await page.addStyleTag({ content: '.n39-bare .glass, .n39-bare .glass * { color: transparent !important } .n39-bare .glass * { visibility: hidden !important }' })
        const means: number[] = []
        for (let menuOpacity = 40; menuOpacity <= 100; menuOpacity += 5) {
          await choose({ menuOpacity }); await page.evaluate(() => document.documentElement.classList.add('n39-bare')); await page.waitForTimeout(300)
          const got = await measure(box); means.push(got.mean)
          say(scheme, 'over', behind, menuOpacity, `text ${got.inks[0].low.toFixed(2)} (${got.inks[0].under.toFixed(0)} % under 4.5)`, `quiet ${got.inks[1].low.toFixed(2)} (${got.inks[1].under.toFixed(0)} % under 4.5)`, `mean ${got.mean.toFixed(2)}`)
        }
        await page.evaluate(() => { document.documentElement.classList.remove('n39-bare'); document.getElementById('n39-picture')?.remove() })
        // The same picture at every step would mean that nothing shines through.
        if (behind === 'picture') expect(Math.abs(means[0] - means[means.length - 1])).toBeGreaterThan(3)
      }
      await page.keyboard.press('Escape'); await page.waitForTimeout(500)
    })
  }

  await step('what drawing it costs', async () => {
    await page.emulateMedia({ colorScheme: 'dark' }); await choose({ menuOpacity: 40 }); await page.waitForTimeout(500)
    const box = await open()
    say('menu', box, await look())
    // Text that grows behind the menu, as a reply does.
    await page.evaluate((b) => {
      const d = document.createElement('div')
      d.style.cssText = `position:fixed;left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px;overflow:hidden;z-index:40;font-size:15px;line-height:26px`
      const p = document.createElement('p'); d.append(p); document.body.append(d)
      let n = 0
      window.setInterval(() => { n += 1; if (n % 150 === 0) p.textContent = ''; p.append(`word${n} `) }, 50)
    }, box)
    const whole = await page.context().browser()?.newBrowserCDPSession()
    if (!whole) throw new Error('no browser session')
    const cpu = async () => {
      const { processInfo } = (await whole.send('SystemInfo.getProcessInfo')) as { processInfo: { type: string; cpuTime: number }[] }
      const of: Record<string, number> = {}
      for (const one of processInfo) of[one.type] = (of[one.type] ?? 0) + one.cpuTime * 1000
      return of
    }
    say('processes', Object.keys(await cpu()))
    const part = async (on: boolean) => {
      await page.evaluate((on) => document.documentElement.toggleAttribute('data-glass', on), on); await page.waitForTimeout(200)
      const from = await cpu()
      const gaps = await page.evaluate(() => new Promise<number[]>((done) => { const g: number[] = []; let last = performance.now(); const end = last + 1000; const tick = (now: number) => { g.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else done(g) }; requestAnimationFrame(tick) }))
      const to = await cpu()
      return { frames: gaps.length, late: gaps.filter((g) => g > 25).length, cost: Object.fromEntries(Object.keys(to).map((k) => [k, ((to[k] ?? 0) - (from[k] ?? 0)) / gaps.length])) }
    }
    const pairs: { solid: Awaited<ReturnType<typeof part>>; glass: Awaited<ReturnType<typeof part>> }[] = []
    for (let i = 0; i < 40; i += 1) { const first = i % 2 === 1; const a = await part(first); const b = await part(!first); pairs.push(first ? { glass: a, solid: b } : { solid: a, glass: b }) }
    const mean = (g: number[]) => g.reduce((a, b) => a + b, 0) / g.length
    say('frames in a second', { solid: mean(pairs.map((p) => p.solid.frames)), glass: mean(pairs.map((p) => p.glass.frames)), lateSolid: mean(pairs.map((p) => p.solid.late)), lateGlass: mean(pairs.map((p) => p.glass.late)) })
    for (const kind of Object.keys(pairs[0].solid.cost)) {
      const diffs = pairs.map((p) => p.glass.cost[kind] - p.solid.cost[kind]); const m = mean(diffs); const se = Math.sqrt(mean(diffs.map((d) => (d - m) ** 2)) / (diffs.length - 1))
      say(`${kind}: solid ${mean(pairs.map((p) => p.solid.cost[kind])).toFixed(2)} ms a frame, glass ${mean(pairs.map((p) => p.glass.cost[kind])).toFixed(2)}; costs ${m.toFixed(2)}, give or take ${(2 * se).toFixed(2)}`)
    }
    await page.keyboard.press('Escape')
  })

  await step('the menus of the Traces page', async () => {
    await choose({ menuOpacity: 40 })
    const traces = page.locator('[data-workspace-pane-id]').filter({ hasText: 'Traces' }).last()
    for (const name of [/group by/i, /all traces/i, /filters/i, /per page/i]) {
      await traces.getByRole('button', { name }).or(traces.getByRole('combobox', { name })).first().click({ timeout: 4_000 }).catch(() => undefined)
      await page.waitForTimeout(700)
      say('traces menu', String(name), (await page.locator('.glass[data-open]').count()) ? await look() : 'none open')
      await page.screenshot({ path: `${PICS}/traces-${String(name).replace(/[^a-z]/g, '')}.png` })
      await page.keyboard.press('Escape'); await page.waitForTimeout(400)
    }
  })

  await step('the setting', async () => {
    await choose({ menuOpacity: 40 }); await page.goto(`${stack.consoleUrl.replace(/\/$/, '')}/#/configuration`); await page.reload()
    const row = page.locator('#settings-general-menu-opacity'); await row.waitFor({ timeout: 30_000 }); await row.scrollIntoViewIfNeeded(); await page.waitForTimeout(1_000)
    await row.screenshot({ path: `${PICS}/setting-40.png` })
    await expect(row).toContainText('hard to read')
    await row.locator('input[type="range"]').focus(); await page.keyboard.press('End')
    await expect(row).toContainText('Solid'); await row.screenshot({ path: `${PICS}/setting-solid.png` })
  })
  say('page errors', errors)
  expect(failed).toEqual([])
})
