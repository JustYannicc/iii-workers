// The documented behaviour of @cursor/sdk that a chat on Manual would rest on: no account, no network, no model.
import { Agent, createFileSystemTools, readOnlyFs, tempFs, emptyFs } from '@cursor/sdk'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const KEY = 'crsr_made_up_key_for_a_test_0123456789'
const cwd = mkdtempSync(join(tmpdir(), 'cursor-check-'))
let bad = 0
const say = (name, good, more = '') => {
  if (!good) bad++
  console.log(`${good ? 'yes' : 'NO '}  ${name}${more ? `: ${more}` : ''}`)
}
const local = (more = {}) => ({ cwd, settingSources: [], sandboxOptions: { enabled: false }, autoReview: false, ...more })
const create = async (options) => {
  const start = Date.now()
  const done = (what) => ({ ...what, ms: Date.now() - start })
  const late = new Promise((r) => setTimeout(() => r({ late: true }), 20_000))
  const made = Agent.create({ apiKey: KEY, model: { id: 'auto' }, ...options }).then(
    (agent) => ({ agent }),
    (error) => ({ error: `${error?.name}: ${String(error?.message).slice(0, 200)}`, kind: error?.name }),
  )
  return done(await Promise.race([made, late]))
}
const show = (r) => `${r.late ? 'no answer in 20 s' : (r.error ?? 'made')} (${r.ms} ms)`

console.log(`node ${process.version}, memory after loading ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`)
const plain = await create({ local: local() })
say('an agent is made without a network', !!plain.agent, show(plain))
const empty = await create({ local: local({ fs: readOnlyFs(emptyFs()) }), tools: ['mcp'] })
say('one with an empty tree and MCP tools only is made', !!empty.agent, show(empty))
const unknown = await create({ local: local(), tools: ['no-such-tool'] })
say('a tool that does not exist is refused', unknown.kind === 'ConfigurationError', show(unknown))
const shell = await create({ local: local({ fs: tempFs() }), tools: ['shell'] })
say('the shell is refused with a tree', shell.kind === 'ConfigurationError', show(shell))
const Shell = await create({ local: local({ fs: tempFs() }), tools: ['Shell'] })
console.log(`     (written "Shell": ${show(Shell)})`)

const tree = tempFs({ '/repo/a.txt': 'before' })
const tools = createFileSystemTools(tree, { workspace: '/repo' })
await tools.Write.execute({ path: '/repo/b.txt', contents: 'in the tree', content: 'in the tree' }).then(
  (call) => console.log(`     (write: ${JSON.stringify(call.result ?? call).slice(0, 160)})`),
  (error) => console.log(`     (write: ${error})`),
)
let inTree = false
try { inTree = String(await tree.read('/repo/b.txt')).includes('in the tree') } catch {}
say('a write lands in the tree', inTree)
say('and not on the disk', !existsSync('/repo') && !readdirSync(cwd).includes('b.txt'))
const refused = await createFileSystemTools(readOnlyFs(tempFs({ '/a.txt': 'x' })), { workspace: '/' }).Write.execute({ path: '/a.txt', contents: 'y' }).catch((e) => ({ thrown: String(e) }))
say('a read-only tree refuses a write', !JSON.stringify(refused).includes('"status":"success"'), JSON.stringify(refused).slice(0, 160))

for (const r of [plain, empty, unknown, shell, Shell]) await r.agent?.close?.()
const holds = (dir) => {
  const found = []
  for (const name of readdirSync(dir)) {
    const file = join(dir, name)
    let info
    try { info = statSync(file) } catch { continue }
    if (info.isDirectory()) found.push(...holds(file))
    else if (info.isFile() && info.size < 2 ** 26 && readFileSync(file).includes(KEY)) found.push(file)
  }
  return found
}
const kept = [homedir(), cwd].flatMap(holds)
say('the key is in no file', kept.length === 0, kept.join(', '))
console.log(`files it made at home: ${readdirSync(homedir()).join(', ') || 'none'}`)
console.log(`memory at the end ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`)
console.log(bad ? `${bad} not as documented` : 'all as documented')
process.exit(bad ? 1 : 0)
