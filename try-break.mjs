// A break in the connection, in a real console: Stop, a queued message and Resume, each when it hits them worst.
import { back, button, check, composer, end, leave, newChat, page, picture, said, say, step, until, wait, wire } from './page.mjs'

const resume = page.locator('button[aria-label="resume"]:visible')
const stop = button(/stop generating/i)
const shown = (l) => l.isVisible()
const SLOW = 'Tell me which trees grow well next to the garden gate, slow please'
const answers = async () => (await said('assistant')).join('\n')
const answering = () => until(async () => /made-up model/.test(await answers()), 30_000)
/** What the page says went wrong. */
const notices = async () => ((await page.locator('body').innerText()).match(/[^\n]*(could not|couldn.t|was not sent|may have arrived)[^\n]*/gi) ?? []).join(' | ').slice(0, 300)
const mark = () => page.evaluate(() => { window.__before = true })
const stayed = () => page.evaluate(() => window.__before === true).catch(() => false)
const queued = page.getByText('Pears, once', { exact: true })
const queue = async () => {
  await composer.click()
  await composer.pressSequentially('Pears, once', { delay: 3 })
  await composer.press('Enter')
}
/** Long enough that the console covers the page. */
const away = async (ms = 4_000) => { await wait(ms); back() }
const returned = async (name) => {
  const ms = await until(async () => !(await page.locator('[data-engine-overlay]').count()), 30_000)
  check(`${name}: the console is back, on the same page`, ms !== null && (await stayed()), `${ms} ms`)
}

const paused = async (name) => {
  check(`${name}: the turn has ended and Resume shows`, (await until(() => shown(resume), 45_000)) !== null, await notices())
  await wait(3_000)
  check(`${name}: the queued message waits, once, and nobody answers it`, (await queued.count()) === 1 && !(await answers()).includes('Pears, once'), `${await queued.count()} times`)
  check(`${name}: the composer is empty`, !(await composer.innerText().catch(() => '')).includes('Pears') && !(await composer.inputValue().catch(() => '')).includes('Pears'))
  await picture(`break-${name.replace(/\W+/g, '-')}`)
  await resume.click()
  check(`${name}: Resume sends it`, (await until(async () => (await answers()).includes('Pears, once'), 90_000)) !== null, await notices())
}

await step('Stop during a break', async () => {
  await mark()
  await say(SLOW); await answering(); await queue(); await wait(1_000)
  leave()
  await stop.click({ timeout: 2_000 })
  await away()
  await returned('Stop during a break')
  await paused('Stop during a break')
})

await step('Stop whose answer is lost', async () => {
  await newChat(); await mark()
  await say(SLOW); await answering(); await queue(); await wait(1_000)
  wire.drop = 'harness::stop_and_hold'
  const n = wire.dropped
  await stop.click()
  check('Stop whose answer is lost: the answer was held back', (await until(() => wire.dropped > n, 20_000)) !== null)
  await away()
  await returned('Stop whose answer is lost')
  await paused('Stop whose answer is lost')
})

await step('Resume whose answer is lost', async () => {
  await newChat(); await mark()
  await say(SLOW); await answering(); await wait(1_000)
  await stop.click()
  check('Resume shows after a Stop', (await until(() => shown(resume), 20_000)) !== null)
  await wait(800)
  wire.drop = 'harness::resume'
  const n = wire.dropped
  await resume.click()
  check('Resume whose answer is lost: the answer was held back', (await until(() => wire.dropped > n, 20_000)) !== null)
  await away()
  await returned('Resume whose answer is lost')
  check('it goes on all the same', (await until(async () => (await answers()).split('three').length > 1, 60_000)) !== null)
  const words = await notices()
  check('and the chat claims no failure', !/could not resume/i.test(words), words)
  check('once, and nothing in the person\'s name', (await said('user')).length === 1 && (await answers()).split('Continue where you left off').length === 2)
  await wait(20_000)
  check('Resume is gone, the chat is finished', !(await shown(resume)))
  await picture('break-Resume-whose-answer-is-lost')
})

await step('A message sent just as the connection goes', async () => {
  await newChat(); await mark()
  await say(SLOW); await answering()
  await composer.click()
  await composer.pressSequentially('Pears, once', { delay: 3 })
  leave()
  await composer.press('Enter', { timeout: 2_000 })
  await away()
  await returned('A message sent just as the connection goes')
  check('it is answered', (await until(async () => (await answers()).includes('Pears, once'), 90_000)) !== null, await notices())
  await wait(3_000)
  check('and stands there once', (await said('user')).filter((text) => text.includes('Pears, once')).length === 1)
  await picture('break-a-message-as-it-goes')
})

await step('Resume after a long break', async () => {
  await newChat(); await mark()
  await say(SLOW); await answering(); await wait(1_000)
  await stop.click()
  await until(() => shown(resume), 20_000)
  leave(); await away(45_000)
  await returned('Resume after a long break')
  check('Resume is there again by itself', (await until(() => shown(resume), 25_000)) !== null)
})
await end()
