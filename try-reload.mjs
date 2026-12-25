// Which chat is open after a reload, and does the Waiting row come back with it?
import { button, check, end, newChat, page, picture, said, say, step, until, wait } from './page.mjs'
const row = page.locator('[data-thread-now]').first()
const words = async () => (await row.innerText({ timeout: 1_000 }).catch(() => '')).replace(/\s+/g, ' ').trim()
const idle = () => until(async () => !(await button(/stop generating/i).isVisible()), 60_000)
const open = async () => (await said('user')).map((t) => t.slice(0, 40))
const kept = () => page.evaluate(() => [localStorage, sessionStorage].map((s) => Object.fromEntries(Object.keys(s).filter((k) => /chat|workspace|convers/i.test(k)).map((k) => [k, String(s.getItem(k)).slice(0, 160)]))))
const reload = async (what) => {
  const before = await open()
  await page.reload(); await page.getByLabel('message composer').waitFor(); await wait(6_000)
  const after = await open()
  check(`${what}: the same chat is open`, before.length > 0 && before[0] === after[0], `${JSON.stringify(before.slice(0, 1))} -> ${JSON.stringify(after.slice(0, 1))}`)
  console.log('  row:', JSON.stringify(await words()))
  await picture(`reload-${what.replace(/\W+/g, '-')}`)
}
await step('start', async () => {
  await say('call shell::exec_bg {"command":"sleep","args":["400"]}')
  await until(async () => /answered/.test((await said('assistant')).join()), 45_000); await idle(); await wait(2_000)
  console.log('  row:', JSON.stringify(await words()), 'kept', JSON.stringify(await kept()))
})
await step('first', () => reload('a chat just begun'))
await step('opened', async () => {
  if ((await open()).length === 0) {
    const entry = page.getByText(/call shell::exec/).first()
    await entry.click(); await until(async () => (await open()).length > 0, 15_000); await wait(2_000)
  }
  console.log('  opened from the list, row:', JSON.stringify(await words()), 'kept', JSON.stringify(await kept()))
  check('the row is there in the opened chat', /sleep/.test(await words()), await words())
  await picture('opened-from-the-list')
  await reload('a chat opened from the list')
})
await step('second', async () => {
  await newChat(); await say('Pears, once')
  await until(async () => /three/.test((await said('assistant')).join()), 30_000); await idle(); await wait(2_000)
  await reload('a second chat')
})
await end()
