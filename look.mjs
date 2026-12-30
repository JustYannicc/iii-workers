// The settings pages of this commit as plain HTML files, styles and fonts inside, to try a look on them without a console.
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const U = 'http://127.0.0.1:27633/', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch(), failed = []
const LOADING = '.configuration-surface [data-slot="skeleton"], .configuration-surface .animate-pulse'
for (const [size, width, height] of [['desk', 1440, 900], ['phone', 390, 844]]) {
  const phone = size === 'phone'
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', deviceScaleFactor: 1, isMobile: phone, hasTouch: phone })
  const page = await context.newPage()
  await page.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' }); await page.waitForTimeout(8000)
  for (const name of ['general', 'appearance', 'permissions', 'chat', 'harnesses', 'all-workers', 'workers/llm-router', 'workers/voice', 'workers/browser', ...(phone ? ['workers'] : [])]) {
    try {
      await page.goto('about:blank')
      await page.goto(`${U}#/configuration${name === 'general' ? '' : `/${name}`}`, { waitUntil: 'domcontentloaded' })
      await page.locator('.configuration-surface').waitFor({ timeout: 60000 }); await page.waitForTimeout(1500)
      await page.waitForFunction((q) => !document.querySelector(q), LOADING, { timeout: 45000 }); await page.waitForTimeout(700)
      const html = await page.evaluate(async () => {
        const inline = async (css, base) => {
          for (const [whole, , url] of [...css.matchAll(/url\((["']?)([^"')]+)\1\)/g)]) {
            if (url.startsWith('data:') || url.startsWith('#')) continue
            try {
              const blob = await (await fetch(new URL(url, base))).blob()
              if (blob.size > 600000) continue
              const data = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob) })
              css = css.replaceAll(whole, `url("${data}")`)
            } catch {}
          }
          return css
        }
        const sheets = []
        for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
          const own = sheet.ownerNode
          const text = own?.tagName === 'STYLE' ? own.textContent : own?.tagName === 'LINK' ? await fetch(own.href).then((r) => r.text(), () => '') : [...sheet.cssRules].map((r) => r.cssText).join('\n')
          sheets.push(await inline(text, own?.href || location.href))
        }
        for (const el of document.querySelectorAll('input')) { el.setAttribute('value', el.value); el.toggleAttribute('checked', el.checked) }
        for (const el of document.querySelectorAll('textarea')) el.textContent = el.value
        const copy = document.documentElement.cloneNode(true)
        for (const el of copy.querySelectorAll('script, style, link, iframe')) el.remove()
        copy.querySelector('head').innerHTML = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' + sheets.map((s) => `<style>${s.replaceAll('</style', '<\\/style')}</style>`).join('')
        return `<!doctype html>${copy.outerHTML}`
      })
      writeFileSync(`${OUT}/${name === 'workers' ? 'menu' : name.replace('workers/', '')}-${size}.html`, html)
      console.log('ok    ', name, size, Math.round(html.length / 1024), 'KB')
    } catch (e) { failed.push(`${name} ${size}: ${e.message.split('\n')[0]}`) }
  }
  await context.close()
}
await browser.close(); console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be'); process.exit(failed.length ? 1 : 0)
