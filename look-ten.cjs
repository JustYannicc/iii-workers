// PW=/path/to/playwright node look-ten.cjs PORT OUT
// Run against a fresh try/start.sh sample. Like the guide, this sends messages and makes a fork.
process.env.III_ENGINE_WS_URL = process.env.III_URL = 'ws://127.0.0.1:9'
const { mkdir } = require('node:fs/promises')
const path = require('node:path')
const { chromium } = require(process.env.PW || 'playwright')
const [port, out] = process.argv.slice(2)
const home = `http://127.0.0.1:${port}/`
const cart = 'Count the cart in cents'
const names = 'Names for the harbour shop'
const long = 'A long chat to scroll'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const role = (root, type, name) => root.getByRole(type, { name, exact: typeof name === 'string' })
const button = (root, name) => role(root, 'button', name)
const words = (root, text) => root.getByText(text, { exact: true })
const visible = (locator) => locator.waitFor({ state: 'visible' })
const hidden = (locator) => locator.waitFor({ state: 'hidden' })
const composer = (p) => role(p, 'textbox', 'message composer')

async function chat(p, title, mark) {
  mark(`open ${title}`)
  await p.goto(home + '#/chat')
  // The row's actions overlap the far end of long titles (ade/web/e2e/harness-stack.ts).
  await visible(p.locator('[data-chat-session-id]').filter({ visible: true }).first())
  const row = button(p, 'open ' + title)
  await words(row, title).click({ position: { x: 4, y: 4 } })
  await visible(row.and(p.locator('[aria-current="page"]')))
  await visible(composer(p.locator('[data-chat-session-hydrated="true"]')))
}

async function send(box, text, key = 'Enter') {
  await box.click()
  await box.pressSequentially(text)
  await box.press(key)
}

async function closePanel(p, title) {
  const heading = role(p, 'heading', title)
  const close = button(p.locator('header').filter({ has: heading }), 'close panel')
  if (await close.isVisible()) {
    await close.click()
    await hidden(close)
  }
}

async function filters(p, title, hash, choices, mark) {
  mark(`open ${title} → Filters → Whose`)
  await p.goto(home + hash)
  await visible(role(p, 'heading', title).first())
  await button(p, /^Filters\b/).click()
  await role(p, 'menuitem', /^Whose\b/).hover()
  for (const choice of choices) await visible(role(p, 'menuitemradio', choice))
}

const pictures = [
  ['01-table', async (p, mark) => {
    await chat(p, 'Which way to page the order list', mark)
    mark('send the comparison and wait for the new table')
    await visible(words(p, 'When a new order comes in'))
    await send(composer(p), 'Compare them in a table')
    const table = p.getByRole('table').filter({ hasText: 'Good for' }).last()
    await visible(words(table, 'exports'))
    await hidden(button(p, 'stop generating'))
    mark('open Copy table under the new reply')
    await table.hover()
    const reply = p.getByRole('article').filter({ hasText: 'Good for' }).last()
    await button(reply, 'Copy table').click()
    for (const name of ['Copy as Markdown', 'Copy as CSV', 'Copy as HTML', 'Copy for chat apps'])
      await visible(role(p, 'menuitem', name))
  }],
  ['02-paused', async (p, mark) => {
    await chat(p, 'The delivery times are wrong on Sundays', mark)
    mark('send the story and wait for Part 1')
    const box = composer(p)
    const queue = role(p, 'region', 'queued messages')
    if (await queue.isVisible()) throw new Error('A message is already waiting. Use a fresh sample.')
    await send(box, 'A long story')
    await visible(role(p, 'heading', 'Part 1').last())
    await visible(button(p, 'stop generating'))
    mark('queue Next? while the story is running')
    await send(box, 'Next?', mod + '+Enter')
    await visible(words(queue, 'Next?'))
    mark('click Stop generating and wait for Paused')
    await button(p, 'stop generating').click()
    await visible(words(queue, 'Paused'))
    await visible(words(queue, 'Next?'))
  }],
  ['03-pinned', async (p, mark) => {
    await chat(p, names, mark)
    mark('right-click the shop names chat and pin it')
    const row = button(p, 'open ' + names)
    await words(row, names).click({ button: 'right', position: { x: 4, y: 4 } })
    await role(p, 'menuitem', /^Pin\b/).click()
    await visible(words(p, 'Pinned').first())
    await visible(button(p, 'Undo'))
    return async () => {
      await button(p, 'Undo').click()
      await hidden(button(p, 'Undo'))
    }
  }],
  ['04-permissions', async (p, mark) => {
    await chat(p, long, mark)
    mark('open Manual and read the three explanations')
    const picker = role(p, 'combobox', 'approval mode')
    await picker.filter({ hasText: 'Manual' }).click()
    for (const line of ['Asks before each function.', 'Allowed functions run, the rest ask.', 'Every function runs, no prompts.'])
      await visible(words(p, line))
  }],
  ['05-cart', async (p, mark) => {
    await chat(p, cart, mark)
    mark('open src/cart.ts:3 and wait for the editor')
    await button(p, /src\/cart\.ts:3\b/).first().click()
    await visible(role(p, 'tab', /cart\.ts/).first())
    await visible(p.getByLabel(/^edit .*cart\.ts\b/).first())
    // The declaration is in the file only. The reply starts at the function.
    await visible(p.getByText(/export\s+type\s+Item/).first())
    return async () => {
      // The chat has a "close panel" too, the editor's is the one on the right.
      const close = button(p, 'close panel')
      const open = await close.count()
      await close.last().click()
      await hidden(close.nth(open - 1))
      // The closed pane is saved a moment later, for the next picture too.
      await p.waitForTimeout(2000)
    }
  }],
  ['06-side-chat', async (p, mark) => {
    await chat(p, cart, mark)
    // Appended history alone has no harness turn for a side chat to inherit.
    mark('finish a turn in the main chat')
    await send(composer(p), 'What can you do?')
    await visible(p.getByText('Everything around me is real:', { exact: false }).last())
    await hidden(button(p, 'stop generating'))
    mark('open Related chats → New')
    const toggle = button(p, /^(Show|Hide) context pane$/)
    await visible(toggle)
    if (await toggle.getAttribute('aria-label') === 'Show context pane') await toggle.click()
    await button(p, 'New side chat').click()
    mark('send in Ask aside… and wait for Bring back')
    const side = role(p, 'textbox', 'Ask aside…')
    await send(side, 'Write the code')
    await visible(p.getByText('This adds up the cart in cents:', { exact: false }).last())
    await visible(button(p, 'Bring back'))
  }],
  ['07-filters', async (p, mark) => {
    await filters(p, 'Issues', '#/issues', ['Assigned to me', 'Opened by me'], mark)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
    await closePanel(p, 'Issues')
    await filters(p, 'Pull requests', '#/pull-requests', ['Waiting for my review'], mark)
    return async () => {
      await p.keyboard.press('Escape')
      await p.keyboard.press('Escape')
      await closePanel(p, 'Pull requests')
    }
  }],
  ['08-find', async (p, mark) => {
    await chat(p, long, mark)
    mark('open Find in chat and count 30 matches for crates')
    await composer(p).press(mod + '+f')
    const bar = role(p, 'search', 'Find in chat')
    const input = role(bar, 'textbox', 'Find in chat')
    await input.fill('crates')
    const count = bar.getByText(/^\d+ of 30$/).first()
    await visible(count)
    const before = Number((await count.innerText()).split(' ')[0])
    mark('advance to the next match with Enter')
    await input.press('Enter')
    await visible(words(bar, `${before % 30 + 1} of 30`).first())
  }],
  ['09-width', async (p, mark) => {
    mark('open General → Appearance → Chat width')
    await p.goto(home + '#/configuration')
    const width = role(p, 'combobox', 'Chat width')
    await width.filter({ hasText: 'Comfortable' }).click()
    mark('choose Wide and reopen the list')
    await role(p, 'option', 'Wide').click()
    await width.filter({ hasText: 'Wide' }).click()
    await visible(p.getByRole('option', { name: 'Wide', exact: true, selected: true }))
    await visible(role(p, 'option', 'Full'))
  }],
  ['10-fork', async (p, mark) => {
    await chat(p, names, mark)
    mark('narrow the chat and open More under the list of names')
    await visible(words(p, 'Pier Nine').first())
    await visible(words(p, 'Tidehouse it is.').first())
    await p.setViewportSize({ width: 412, height: 880 })
    await button(p, 'More reply actions').first().click()
    mark('fork from the first response and check where the copy ends')
    await role(p, 'menuitem', 'Fork from this response').click()
    await visible(words(p, 'Forked from').first())
    await visible(words(p, 'Pier Nine').first())
    await hidden(words(p, 'Tidehouse it is.').first())
  }],
]

async function main() {
  if (!out || !/^\d+$/.test(port) || +port < 1 || +port > 65535 || [3113, 49134].includes(+port))
    throw new Error('Use node look-ten.cjs PORT OUT with the try console port, normally 18113.')
  await mkdir(out, { recursive: true })
  const browser = await chromium.launch()
  try {
    for (const [name, run] of pictures) {
      let context, page, step = 'open a clean browser context'
      const mark = (what) => { step = what }
      const shot = (base) => page.screenshot({
        path: path.join(out, base + '.png'), animations: 'disabled', caret: 'hide', timeout: 10000,
      })
      try {
        context = await browser.newContext({
          viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1,
          colorScheme: 'light', locale: 'en-US', reducedMotion: 'reduce', serviceWorkers: 'block',
        })
        await context.route(/^https?:\/\//, (route) =>
          new URL(route.request().url()).origin === new URL(home).origin ? route.continue() : route.abort())
        page = await context.newPage()
        page.setDefaultTimeout(20000)
        page.on('pageerror', (error) => console.warn(name, 'page error', error.message))
        const after = await run(page, mark)
        mark('save the picture')
        await page.evaluate(() => document.fonts.ready.then(() => true))
        await page.waitForTimeout(300)
        await shot(name)
        if (after) {
          mark('restore the view after the picture')
          await after()
        }
        console.log('ok', name)
      } catch (error) {
        process.exitCode = 1
        console.error('FAILED', name, step, '\n' + String(error).slice(0, 1100))
        if (page) await shot(name + '-failed').catch(() => {})
      } finally {
        await context?.close().catch((error) => {
          process.exitCode = 1
          console.error('FAILED', name, 'close context', error.message)
        })
      }
    }
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  process.exitCode = 1
  console.error('FAILED', error.message)
})
