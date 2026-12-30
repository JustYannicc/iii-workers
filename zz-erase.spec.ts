import type { Page } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

/** Do erased words come back in the message box, or stay in the session? */
test.use({ scenario: 'console-streamed-text', actionTimeout: 20_000, viewport: { width: 1440, height: 900 } })
test.setTimeout(420_000)
const WORDS = 'Review my current changes and identify issues I should fix'
const say = (...words: unknown[]) => console.log('ERASE', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
const box = (page: Page) => page.getByLabel('message composer').first()

const watch = (page: Page) =>
  box(page).evaluate((element) => {
    const w = window as unknown as { seen: string[]; stop?: () => void }
    w.stop?.()
    const read = () => (element.textContent ?? '').slice(0, 12)
    w.seen = [read()]
    const observer = new MutationObserver(() => {
      if (w.seen.at(-1) !== read()) w.seen.push(read())
    })
    observer.observe(element, { childList: true, subtree: true, characterData: true })
    w.stop = () => observer.disconnect()
  })
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: string[] }).seen)
const byKeys = async (page: Page, wait: number) => {
  await page.keyboard.press('Control+A')
  await page.waitForTimeout(wait)
  await page.keyboard.press('Delete')
}
const ways: [string, (page: Page) => Promise<void>][] = [
  ['the script, fill with nothing', (page) => box(page).fill('')],
  ['keys, at once', (page) => byKeys(page, 0)],
  ['keys, a person', (page) => byKeys(page, 100)],
]

for (const [way, erase] of ways) {
  test(`new chat: ${way}`, async ({ page, stack }) => {
    await page.goto(stack.consoleUrl)
    await expect(box(page)).toBeVisible({ timeout: 45_000 })
    await page.waitForTimeout(3_000)
    const bad: unknown[] = []
    for (let round = 0; round < 24; round++) {
      await box(page).click()
      await page.keyboard.insertText(WORDS)
      await expect(box(page)).toContainText('Review')
      await page.waitForTimeout([0, 100, 700][round % 3])
      await watch(page)
      await erase(page)
      await page.waitForTimeout(1_200)
      const left = (await box(page).textContent()) ?? ''
      const steps = await seen(page)
      if (left) {
        bad.push({ round, kind: steps.includes('') ? 'CAME BACK' : 'WAS NEVER ERASED', steps })
        await byKeys(page, 300)
        await expect(box(page)).toHaveText('')
      }
    }
    say('new chat,', way, `${bad.length} of 24`, bad)
    expect(bad).toEqual([])
  })
}

for (const delay of [0, 2_000]) {
  test(`started chat: the save takes ${delay} ms`, async ({ page, stack }) => {
    let hold = 0
    const saves: unknown[] = []
    await page.routeWebSocket(/.*/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((raw) => {
        let m: { type?: string; function_id?: string; data?: { draft?: string } } = {}
        try {
          m = JSON.parse(String(raw))
        } catch {}
        if (m.type !== 'invokefunction' || m.function_id !== 'session::set-draft') return server.send(raw)
        saves.push(m.data?.draft ?? '(nothing)')
        setTimeout(() => server.send(raw), hold)
      })
      server.onMessage((raw) => ws.send(raw))
    })
    await openSession(page, stack)
    const composer = page.locator(`[data-chat-session-id="${stack.ready.session.id}"]`).getByLabel('message composer')
    const kept = async () => {
      const answer = (await stack.invoke('session::get', { session_id: stack.ready.session.id })) as { meta?: { draft?: string }; draft?: string }
      return answer.meta?.draft ?? answer.draft ?? ''
    }
    const write = async (text: string) => {
      await composer.click()
      await page.keyboard.insertText(text)
      await expect(composer).toContainText(text)
    }
    await write('One')
    await expect.poll(kept, { timeout: 15_000 }).toBe('One')
    await byKeys(page, 150)
    await expect(composer).toHaveText('')
    await expect.poll(kept, { timeout: 15_000 }).toBe('')
    hold = delay
    await write(WORDS)
    // Its save goes out after half a second; now they are erased.
    await page.waitForTimeout(700)
    await byKeys(page, 150)
    await expect(composer).toHaveText('')
    await page.waitForTimeout(2 * delay + 3_000)
    const session = await kept()
    await openSession(page, stack)
    await page.waitForTimeout(2_000)
    const after = (await composer.textContent()) ?? ''
    say('started chat, save takes', delay, { saves, session, 'in the box after a reload': after })
    expect({ session, after }).toEqual({ session: '', after: '' })
  })
}
