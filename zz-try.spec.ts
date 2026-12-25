import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 } })
test.setTimeout(720_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('the IDE terminal runs on the shared terminal', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  // So a click on an element that never appears fails fast instead of hanging
  // to the test timeout.
  page.setDefaultTimeout(15_000)
  const dir = mkdtempSync('/tmp/n15-')
  const log = (name: string) => openSync(path.join(PICS, `${name}.log`), 'a')
  const say = (...w: unknown[]) =>
    console.log('TRY', ...w.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))))

  // A folder for the terminal to open in, with a file for vim and a bit of tree.
  const root = path.join(dir, 'repo')
  mkdirSync(path.join(root, 'src'), { recursive: true })
  writeFileSync(path.join(root, 'README.md'), '# shared terminal demo\n')
  writeFileSync(path.join(root, 'src/main.ts'), 'export const hi = "你好世界"\n')

  const engine = stack.ready.engine_url
  const ide = spawn(
    path.join(BIN, 'ide'),
    ['--config', path.join(REPO, 'ide/config.yaml'), '--url', engine],
    { cwd: dir, stdio: ['ignore', log('ide'), log('ide')] },
  )

  const shot = async (name: string) => {
    // The pane's action HUD is hover-only; move the cursor off the terminal so
    // it fades and the top line is not obscured in the picture.
    await page.mouse.move(2, 2)
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${PICS}/${name}.png` })
  }
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/failed-${name}.png` }).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }

  // The terminal draws onto a canvas; type into it once it is focused.
  const term = page.locator('canvas').first()
  const type = async (text: string) => {
    await term.click({ position: { x: 20, y: 20 } }).catch(() => undefined)
    await page.keyboard.type(text)
  }
  const run = async (command: string) => {
    await type(command)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1_200)
  }

  try {
    const session_id = stack.ready.session.id
    // The chat's folder: the IDE page and its terminal open here.
    await stack.invoke('session::patch-meta', {
      session_id,
      set: { fs_scope: { root } },
    })
    // The harness hears of the IDE's functions with a short delay.
    await page.waitForTimeout(6_000)
    await openSession(page, stack)

    // Open the IDE worker page in place (no reload, so the chat stays selected),
    // then let it mount before reading the window or clicking.
    await page.evaluate(() => {
      window.location.hash = '#/worker/ide'
    })
    await page
      .getByRole('heading', { name: 'IDE', level: 1 })
      .waitFor({ timeout: 30_000 })
      .catch(() => undefined)
    await page.waitForTimeout(2_000)

    await step('0. this console publishes the shared terminal', async () => {
      const published = await page.evaluate(
        () =>
          !!(
            window as unknown as {
              __III_CONSOLE__?: { api?: { components?: Record<string, unknown> } }
            }
          ).__III_CONSOLE__?.api?.components?.SharedTerminal,
      )
      expect(published).toBe(true)
    })

    await step('1. a terminal opens on the Ghostty engine', async () => {
      // The IDE's welcome screen opens a shell from the "Terminal · A shell in …"
      // card; the "New terminal" button only exists once one is already open.
      const opener = page.getByText(/A shell in/i).first()
      if (await opener.count()) await opener.click()
      else await page.getByRole('button', { name: 'New terminal' }).first().click()
      await term.waitFor({ state: 'visible', timeout: 30_000 })
      await run('echo "shared terminal: $TERM"; tput colors')
      await shot('1-open')
    })

    await step('2. colours, a wide character and a Nerd Font glyph', async () => {
      await run(
        `printf '\\033[31mred \\033[32mgreen \\033[34mblue\\033[0m  \\uf126 main  你好世界\\n'`,
      )
      await shot('2-colours')
    })

    await step('3. vim', async () => {
      await run('vim README.md')
      await shot('3-vim')
      await page.keyboard.press('Escape')
      await type(':q!')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(800)
    })

    await step('4. less', async () => {
      await run('less /etc/os-release')
      await shot('4-less')
      await type('q')
      await page.waitForTimeout(500)
    })

    await step('5. htop', async () => {
      await run('htop')
      await shot('5-htop')
      await type('q')
      await page.waitForTimeout(500)
    })

    await step('6. a long build output', async () => {
      await run('ls -R /usr/lib 2>/dev/null | head -n 20000')
      await shot('6-long-output')
    })

    await step('7. one very long line wraps', async () => {
      await run(`printf 'A%.0s' $(seq 1 600); printf ' END\\n'`)
      await shot('7-long-line')
    })

    await step('8. resize while something prints', async () => {
      await type('while true; do date; done')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(600)
      await page.setViewportSize({ width: 1000, height: 760 })
      await page.waitForTimeout(600)
      await shot('8-resize')
      await page.keyboard.press('Control+C')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(500)
    })

    await step('9. tmux', async () => {
      await run('tmux new -s demo')
      await page.waitForTimeout(800)
      await run('echo inside tmux; printf "\\033[36mpane\\033[0m\\n"')
      await shot('9-tmux')
      await page.keyboard.press('Control+B')
      await type('&')
      await page.waitForTimeout(300)
      await type('y')
      await page.waitForTimeout(500)
    })

    await step('10. two panes side by side', async () => {
      const split = page.getByRole('button', { name: 'Split right' })
      if (await split.count()) {
        await split.first().click()
        await page.waitForTimeout(1_000)
        const second = page.locator('canvas').nth(1)
        await second.click({ position: { x: 20, y: 20 } }).catch(() => undefined)
        await page.keyboard.type('echo second pane')
        await page.keyboard.press('Enter')
        await page.waitForTimeout(800)
      }
      await shot('10-two-panes')
    })

    await step('11. on a phone', async () => {
      // Before the reload, so it runs on the live engine (a clean picture).
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(1_000)
      if (!(await term.count())) {
        const opener = page.getByText(/A shell in/i).first()
        if (await opener.count()) await opener.click()
      }
      await term
        .waitFor({ state: 'visible', timeout: 30_000 })
        .catch(() => undefined)
      await run('echo "hello from a phone"; ls')
      await shot('11-phone')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(500)
    })

    await step('12. close the tab and come back — the screen replays', async () => {
      // A real "come back": reload the whole page (the hash, so it returns to
      // the IDE). The engine stays up (scenario timeout raised for this proof),
      // so the terminal can reclaim its shell lease and replay its screen.
      await page.reload()
      await page
        .getByRole('heading', { name: 'IDE', level: 1 })
        .waitFor({ timeout: 30_000 })
        .catch(() => undefined)
      await page.waitForTimeout(3_000)
      // Note in the log whether the pane returned on its own, or needed a click.
      const cameBack = (await term.count()) > 0
      say('replay: pane auto-returned?', cameBack)
      if (!cameBack) {
        const opener = page.getByText(/A shell in/i).first()
        if (await opener.count()) await opener.click()
      }
      await term.waitFor({ state: 'visible', timeout: 30_000 })
      await shot('12-replay')
    })

    say('failed steps', failed)
    expect(failed).toEqual([])
    say('ALL STEPS DONE')
  } catch (error) {
    await page.screenshot({ path: `${PICS}/failed.png` }).catch(() => undefined)
    throw error
  } finally {
    ide.kill('SIGTERM')
  }
})
