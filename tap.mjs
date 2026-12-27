// Which way of keeping the focus in a text field lets a tapped button still get its click?
import { chromium, webkit } from 'playwright'
const page_ = `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><textarea id=t></textarea>${['none', 'pointerdown', 'mousedown', 'touchstart'].map((w) => `<p><button id=${w} style="width:80px;height:60px">${w}</button></p>`).join('')}<script>
for (const b of document.querySelectorAll('button')) { b.clicks = 0; b.seen = []; b.onclick = () => b.clicks++
  for (const e of ['pointerdown','touchstart','touchend','pointerup','pointercancel','mousedown','mouseup','click']) b.addEventListener(e, () => b.seen.push(e))
  if (b.id !== 'none') b.parentElement.addEventListener(b.id, (e) => e.preventDefault(), { passive: false }) }
</script>`
for (const [name, type] of Object.entries({ webkit, chromium })) {
  const browser = await type.launch()
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage()
  await page.setContent(page_)
  for (const way of ['none', 'pointerdown', 'mousedown', 'touchstart']) {
    await page.locator('#t').focus()
    await page.locator('#' + way).tap({ timeout: 4000 }).catch((e) => console.log(name, way, 'NO TAP', e.message.split('\n').slice(0, 9).join(' ')))
    await page.waitForTimeout(500)
    console.log(name, way, JSON.stringify(await page.evaluate((id) => { const b = document.getElementById(id); return { clicks: b.clicks, keepsFocus: document.activeElement.id === 't', seen: b.seen.join(' ') } }, way)))
  }
  await browser.close()
}
