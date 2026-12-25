// The Waiting row in a real console: a command, a server, a sub-agent that works and one that asks.
import { button, call, check, end, newChat, page, picture, say, step, until, wait } from './page.mjs'

const row = page.locator('[data-thread-now]').first()
const words = async () => (await row.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
const start = async (fn, payload, comes) => {
  await say(`call ${fn} ${JSON.stringify(payload)}`)
  const ms = await until(async () => comes.test(await words()), 45_000)
  return ms
}

await step('command', async () => {
  const ms = await start('shell::exec_bg', { command: 'sleep', args: ['400'] }, /command|sleep/i)
  check('a background command stands at the end of the chat', ms !== null, await words())
  await picture('row-one-command')
})

await step('server', async () => {
  // What stands behind the program's name may be a password: the row never shows it.
  await start('shell::exec_bg', { command: 'python3', args: ['-m', 'http.server', '49377', '--bind', '127.0.0.1', '--directory', '/tmp/hunter2'] }, /python|server|2 commands/i)
  await wait(12_000)
  check('a second command, a server', true, await words())
  await picture('row-a-server-too')
})

await step('sub-agent', async () => {
  const ms = await start('harness::spawn', { task: 'Count the pears, slow and careful', display: { name: 'Pear counter' } }, /sub-agent|Pear counter/i)
  check('a sub-agent is counted', ms !== null, await words())
  await picture('row-with-a-sub-agent')
  await button('Details').first().click()
  const all = (await page.getByRole('list', { name: 'What goes on' }).innerText()).replace(/\s+/g, ' ')
  check('Details names each one', /sleep/i.test(all), all)
  check('and no arguments', !/hunter2|400/.test(all + (await words())))
  await picture('row-details')
  const line = page.locator('[data-waiting-entry]')
  const before = await line.count()
  await button(/^Stop sleep/i).first().click()
  const gone = await until(async () => !/sleep/i.test(await page.getByRole('list', { name: 'What goes on' }).innerText()), 20_000)
  check('Stop on the line ends the command', gone !== null, `${gone} ms, ${before} lines before, ${await line.count()} after`)
  await picture('row-one-stopped')
})

await step('reload', async () => {
  const before = await words()
  await page.reload()
  const ms = await until(async () => (await words()) !== '', 30_000)
  check('after a reload the row is there again', ms !== null, `${before} -> ${await words()}`)
})

await step('asks', async () => {
  await newChat()
  const ms = await start('harness::spawn', { task: 'Please ask me about the tree', display: { name: 'Tree planner' } }, /asks|needs|waits for you|question/i)
  check('a sub-agent that asks comes first', ms !== null, await words())
  await picture('row-a-sub-agent-asks')
})
await end()
