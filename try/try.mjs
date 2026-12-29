import { createRequire } from 'node:module'
const W = process.env.ROOT + '/browser/ui/'
const { build } = createRequire(W + 'package.json')('esbuild')
const { chromium } = createRequire(process.env.ROOT + '/ade/web/package.json')('@playwright/test')
import fs from 'node:fs'
const D = import.meta.dirname
const stub = { name: 'stub', setup(b) {
  b.onResolve({ filter: /^@iii-dev\/console-ui/ }, (a) => ({ path: a.path, namespace: 's' }))
  b.onLoad({ filter: /.*/, namespace: 's' }, (a) => ({ contents: a.path.includes('ui-classes') ? 'module.exports={}' : 'module.exports={AnnotationLayer:undefined,StatusPanel:()=>null}' })) } }
const out = await build({ entryPoints: [D + '/page.tsx'], bundle: true, write: false, plugins: [stub], nodePaths: [W + 'node_modules'], jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'error' })
const css = fs.readFileSync(W + 'styles.css', 'utf8')
const vars = ':root{--color-panel:#f7f7f5;--color-panel-raised:#fff;--color-edge:#ddd;--color-ink:#111;--color-ink-faint:#777;--color-rule-focus:#36f;--radius-md:8px}body{margin:0}'
const html = `<!doctype html><meta name=viewport content="width=device-width"><style>${vars}${css}</style><div id=root></div><script>${out.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script>`
const browser = await chromium.launch(); let bad = 0
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); bad += !ok; console.log(ok ? 'ok ' : 'BAD', name, JSON.stringify(got), ok ? '' : 'wanted ' + JSON.stringify(want)) }
async function open(opts) {
  const page = await (await browser.newContext(opts)).newPage(); page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message) })
  await page.setContent(html); await page.waitForSelector('.br-ui-vp-img')
  const cdp = await page.context().newCDPSession(page)
  const sent = async () => { await page.waitForTimeout(260); return page.evaluate(() => window.sent.splice(0)) }
  const focused = () => page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName)
  return { page, cdp, sent, focused }
}
{
  const { page, cdp, sent, focused } = await open({ viewport: { width: 600, height: 560 } })
  const key = async (text, code, modifiers) => { for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: text, code, modifiers, ...(type === 'keyDown' ? { text } : {}) }) }
  await page.mouse.click(300, 300); check('mouse click', await sent(), ['click']); check('focus', await focused(), 'br-ui-vp-typing')
  check('no ring by mouse', await page.evaluate(() => !!document.querySelector('.is-ringed')), false)
  await page.keyboard.type('ab c'); check('plain', (await sent()).join(''), 'ab c')
  await key('@', 'KeyG', 1); await key('#', 'Digit3', 1); await key('[', 'Digit5', 1); check('Option', await sent(), ['@', '#', '['])
  await page.keyboard.press('Backspace'); await page.keyboard.press('Enter'); await page.keyboard.press('Tab'); check('named', await sent(), ['<Backspace>', '<Enter>', '<Tab>'])
  await cdp.send('Input.imeSetComposition', { text: '^', selectionStart: 1, selectionEnd: 1 }); check('dead key alone', await sent(), [])
  await cdp.send('Input.insertText', { text: 'ê' }); check('accent', await sent(), ['ê'])
  await page.keyboard.type('x'); check('after it', await sent(), ['x'])
  for (const chord of ['Control+z', 'Control+Backspace', 'Control+a', 'Control+z', 'Control+Shift+z', 'Alt+Backspace']) await page.keyboard.press(chord)
  check('chords', await sent(), []); await page.keyboard.type('y'); check('typing after chords', await sent(), ['y'])
  await page.evaluate(() => { window.chords = []; window.addEventListener('keydown', (e) => { if (e.ctrlKey || e.altKey) { window.chords.push(e.target.tagName + ' ' + e.code); if (e.code === 'KeyF') e.preventDefault(); window.taken = e.defaultPrevented } }) })
  await page.keyboard.press('Control+f'); await page.keyboard.press('Alt+t'); check('shortcuts reach the console from the surface', await page.evaluate(() => window.chords.filter((c) => !/Control|Alt/.test(c))), ['DIV KeyF', 'DIV KeyT']); check('and type nothing', await sent(), [])
  await page.evaluate(() => { const d = new DataTransfer(); d.setData('text/plain', 'pa ste'); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) })
  check('paste', await sent(), ['pa ste'])
  await page.mouse.click(300, 200); await sent(); await page.keyboard.type('k'); check('second click keeps typing', await sent(), ['k'])
  await page.keyboard.press('Shift+Escape'); check('way out', await focused(), 'BODY')
  await page.focus('#before'); await page.keyboard.press('Tab'); check('by keyboard', [await focused(), await page.evaluate(() => !!document.querySelector('.is-ringed'))], ['br-ui-vp-typing', true])
  await page.screenshot({ path: D + '/desktop.png' })
  await page.evaluate(() => window.annotate(true)); await page.waitForTimeout(50); check('annotate', (await focused()).includes('is-annotating'), true)
  await page.keyboard.type('n'); check('annotate types nothing', await sent(), [])
  await page.evaluate(() => window.annotate(false)); await page.waitForTimeout(50); await page.keyboard.type('b'); check('back', await sent(), ['b'])
  check('no button', await page.isVisible('.br-ui-vp-keyboard'), false)
}
{
  const { page, cdp, sent, focused } = await open({ viewport: { width: 390, height: 640 }, hasTouch: true, isMobile: true })
  await page.touchscreen.tap(200, 200); check('tap', await sent(), ['click']); check('tap opens no keyboard', (await focused()).startsWith('br-ui-vp-typing'), false)
  await page.keyboard.type('h'); check('real keyboard on a tablet', await sent(), ['h'])
  await page.tap('.br-ui-vp-keyboard'); check('button', [await focused(), await sent()], ['br-ui-vp-typing', []])
  await page.screenshot({ path: D + '/phone.png' })
  for (const t of ['h', 'he', 'helo']) await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length })
  check('live word', await sent(), ['h', 'e', 'lo'])
  await cdp.send('Input.insertText', { text: 'hello' }); check('corrected', await sent(), ['<Backspace>', 'lo'])
  await page.keyboard.press('Control+f'); await sent()
  await page.touchscreen.tap(200, 260); check('tap keeps it open', [await sent(), await focused()], [['click'], 'br-ui-vp-typing'])
  await page.tap('.br-ui-vp-keyboard'); check('button closes', [await focused(), await sent()], ['BODY', []])
  await page.touchscreen.tap(200, 200); await page.mouse.click(200, 220); await sent(); check('touch, then mouse', await focused(), 'br-ui-vp-typing')
}
await browser.close(); console.log(bad ? `${bad} BAD` : 'all ok'); process.exit(bad ? 1 : 0)
