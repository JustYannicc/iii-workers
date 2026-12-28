import { execSync, spawn } from 'node:child_process'
import { test } from '@playwright/test'
// The web process dies when Tab walks through the chat list. gdb stands beside it from the start and says where.
const soon = <T,>(p: Promise<T>, ms = 8000) => Promise.race([p.then((v) => v as T | 'HUNG', () => 'HUNG' as const), new Promise<'HUNG'>((r) => setTimeout(() => r('HUNG'), ms))])
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
for (let round = 0; round < 70; round++)
  test(`tab ${round}`, async ({ page }) => {
    await page.goto('/transcript-stress.html?sidebar=300')
    await page.locator('[aria-label="open Chat 0 about something long enough to fade"]').first().focus()
    const pid = execSync('pgrep -n WPEWebProcess || pgrep -nf WPEWebProcess', { encoding: 'utf8' }).trim()
    const gdb = spawn('gdb', ['-p', pid, '-batch', '-ex', 'set pagination off', '-ex', 'handle all nostop noprint pass', '-ex', 'handle SIGSEGV SIGABRT SIGILL SIGBUS SIGFPE SIGTRAP stop print pass', '-ex', 'continue', '-ex', 'info registers rip', '-ex', 'bt 40', '-ex', 'continue', '-ex', 'bt 12'])
    let said = ''; gdb.stdout.on('data', (d) => { said += d }); gdb.stderr.on('data', (d) => { said += d })
    for (let t = 0; t < 60 && !/Continuing/.test(said); t++) await wait(500)
    let stuck = false
    for (let step = 0; step < 90 && !stuck; step++)
      if ((await soon(page.keyboard.press('Tab').then(() => 1))) === 'HUNG') {
        stuck = true; await wait(15000)
        console.log(`DIED round ${round} step ${step}\n${said.split('\n').filter((l) => /signal|SIG|^#|exited|terminated|Kill|rip/.test(l)).map((l) => `STACK ${l.slice(0, 260)}`).join('\n')}`)
      }
    if (!stuck) console.log('fine')
    gdb.kill('SIGKILL')
  })
