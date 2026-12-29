// Settings before (iii's released console) and after (this commit), then what a click does.
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const BEFORE = 'http://127.0.0.1:27631/', AFTER = 'http://127.0.0.1:27633/', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const failed = [], noise = new Set()
const check = async (what, wait) => { try { const v = await wait; if (v === false) throw new Error('not so'); console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const browser = await chromium.launch()
const open = async (phone, theme) => {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, colorScheme: theme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone })
  const page = await context.newPage()
  page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
  page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 160)))
  return page
}
const LOADING = '.configuration-surface [data-slot="skeleton"], .configuration-surface .animate-pulse'
const settle = async (page) => {
  await page.locator('.configuration-surface').waitFor({ timeout: 60000 })
  await page.waitForTimeout(1200)
  await page.waitForFunction((q) => !document.querySelector(q), LOADING, { timeout: 45000 }).catch(() => failed.push(`still loading: ${page.url()}`))
  await page.waitForTimeout(500)
}
const go = async (page, url) => { await page.goto('about:blank'); await page.goto(url, { waitUntil: 'domcontentloaded' }); await settle(page) }
const item = (page, name) => page.getByRole('complementary', { name: 'Settings navigation' }).getByRole('button', { name, exact: true })
try {
  for (const [which, url] of [['before', BEFORE], ['after', AFTER]]) { // the first load is slow, on a page of its own
    const warm = await open(false, 'dark'); await warm.goto(url, { timeout: 180000, waitUntil: 'domcontentloaded' })
    await check(`${which}: the console opens`, warm.getByRole('button', { name: /new chat/i }).first().waitFor({ timeout: 180000 })); await warm.context().close()
  }
  const view = async ([phone, theme]) => {
    const end = `${phone ? 'phone' : 'desk'}-${theme}`, page = await open(phone, theme)
    await go(page, `${BEFORE}#/configuration`); await page.screenshot({ path: `${OUT}/before-general-${end}.png` })
    if (phone) { await go(page, `${BEFORE}#/configuration/workers`); await page.screenshot({ path: `${OUT}/before-menu-${end}.png` }) }
    else { await go(page, `${BEFORE}#/configuration/workers/llm-router`); await page.screenshot({ path: `${OUT}/before-worker-${end}.png` }) }
    for (const name of ['general', 'appearance', 'chat', 'harnesses', 'permissions', 'projects', 'all-workers', 'workers/llm-router', 'workers/ide', 'workers/voice', 'workers/browser', ...(phone ? ['workers'] : [])]) {
      await go(page, `${AFTER}#/configuration${name === 'general' ? '' : `/${name}`}`)
      await page.screenshot({ path: `${OUT}/after-${name === 'workers' ? 'menu' : name.replace('workers/', '')}-${end}.png` })
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      if (wide > 0) failed.push(`${name} ${end}: ${wide}px too wide`)
    }
    await page.context().close()
  }
  // Two at a time: four loading at once made the engine slow, not the page.
  await Promise.all([view([false, 'dark']), view([true, 'light'])]); await Promise.all([view([false, 'light']), view([true, 'dark'])])
  const page = await open(false, 'dark')
  await go(page, `${AFTER}#/configuration`)
  const menu = await page.getByRole('complementary', { name: 'Settings navigation' }).innerText()
  console.log('       menu:', menu.replace(/\n+/g, ' | '))
  await check('no technical name in the menu', !/default|·/i.test(menu))
  await check('no empty page', page.goto(`${AFTER}#/configuration/harnesses`).then(() => page.getByRole('heading', { name: 'Harnesses', level: 2 }).waitFor({ timeout: 20000 })))
  for (const [name, title] of [['Appearance', 'Appearance'], ['Providers', 'Providers'], ['Workers', 'Workers'], ['General', 'General']]) {
    await check(`a click on ${name} opens it`, item(page, name).click({ timeout: 8000 }).then(() => page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor({ timeout: 8000 })))
    await check(`${name} is marked in the menu`, page.locator('[aria-current="page"]', { hasText: name }).first().waitFor({ timeout: 4000 }))
  }
  await item(page, 'Workers').click()
  const first = page.locator('main li button').first(), label = (await first.innerText()).split('\n')[0]
  await first.click(); await check(`Workers: a row opens ${label}`, page.getByRole('heading', { level: 1, name: label, exact: true }).waitFor({ timeout: 10000 }))
  await page.getByRole('button', { name: 'Workers', exact: true }).last().click(); await check('the path leads back', page.getByRole('heading', { level: 1, name: 'Workers', exact: true }).waitFor({ timeout: 8000 }))
  const search = page.getByRole('combobox', { name: 'Search settings' })
  await search.fill('send'); await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/after-search-desk-dark.png` })
  await search.press('Enter'); await check('search leads to the row on its page', page.locator('#settings-general-send-key').waitFor({ timeout: 8000 }))
  await search.fill('')
  await item(page, 'General').click()
  const bell = page.getByRole('switch', { name: 'Completion bell' }), was = await bell.getAttribute('aria-checked')
  await bell.click(); await check('a switch applies at once', page.waitForFunction((w) => document.querySelector('[role=switch][aria-label="Completion bell"]')?.getAttribute('aria-checked') !== w, was, { timeout: 4000 }))
  await page.keyboard.press('Escape'); await check('Escape closes settings', page.locator('.configuration-surface').waitFor({ state: 'detached', timeout: 8000 }))
  await page.context().close()
  const small = await open(true, 'dark')
  await go(small, `${AFTER}#/configuration/workers`)
  await check('phone: the menu opens a page', item(small, 'Workers').tap().then(() => small.getByRole('heading', { level: 1, name: 'Workers' }).waitFor({ timeout: 8000 })))
  await check('phone: back to the menu', small.getByRole('button', { name: 'All settings' }).tap().then(() => item(small, 'General').waitFor({ timeout: 8000 })))
} catch (e) { failed.push(String(e.message).slice(0, 400)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${Date.now()}.png` }).catch(() => {}) }
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
