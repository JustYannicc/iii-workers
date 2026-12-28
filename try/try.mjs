// The four chat tools of mcp-server on a running engine, asked as an MCP client asks.
import assert from 'node:assert/strict'
import { call, rpc, start, tool } from './mcp.mjs'
const val = (r) => { assert(!r.err, r.text); return JSON.parse(r.text) }
const fn = async (id, payload) => val(await call(id, payload)).result
const step = (name, value) => console.log(`\n## ${name}\n${JSON.stringify(value, null, 1)}`)
const timed = async (work) => { const from = Date.now(); const value = await work(); return [value, Date.now() - from] }
const model = { model: 'gpt-6.3-astra', provider: 'openai' }
const all = { options: { functions: { allow: ['*'] } } }

await start()
const listed = (await rpc('tools/list', {})).result.tools.map((t) => t.name)
for (const name of ['iii_project_list', 'iii_chat_list', 'iii_chat_read', 'iii_chat_wait']) assert(listed.includes(name), name)

const { project } = await fn('harness::projects::create', { name: 'Garden', color: 'green', folders: [`${process.cwd()}/garden`] })
const projects = val(await tool('iii_project_list', {}))
step('projects', projects)
assert.deepEqual(projects, { projects: [{ project_id: project.id, name: 'Garden', folders: ['garden'] }] })

const session = { metadata: { project_id: project.id } }
// Three chats at the same time: a slow answer, a held call, a long text.
let slow, held
async function slowOne() {
slow = (await fn('harness::send', { message: 'Write a slow story about the pear tree', session, ...model })).session_id
const [short, shortMs] = await timed(async () => val(await tool('iii_chat_wait', { chat_id: slow, wait_ms: 2000 })))
step(`wait 2 s, took ${shortMs} ms`, short)
assert.equal(short.state, 'still_working')
assert(shortMs >= 1900 && shortMs < 6000)
let end, ms = 0
for (let i = 0; i < 4 && end?.state !== 'done'; i++) [end, ms] = await timed(async () => val(await tool('iii_chat_wait', { chat_id: slow, wait_ms: 25000 })))
step(`wait for the end, took ${ms} ms`, end)
assert.equal(end.state, 'done')
assert.match(end.reply, /made-up model/)
assert(ms < 24000, `the end of the turn woke the wait, not its time limit (${ms} ms)`)
assert(!('note' in end), end.note)
}
async function heldOne() {

held = (await fn('harness::send', { message: 'run it', session, ...model, ...all })).session_id
const [needs, needsMs] = await timed(async () => val(await tool('iii_chat_wait', { chat_id: held, wait_ms: 25000 })))
step(`a held call, took ${needsMs} ms`, needs)
assert.equal(needs.state, 'needs_person')
assert.deepEqual(needs.waiting_for, [{ kind: 'approval', summary: 'Call shell::exec' }])
assert(needsMs < 15000)
const waiting = val(await tool('iii_chat_read', { chat_id: held }))
step('read while it waits', waiting)
const calls = waiting.messages.flatMap((m) => m.calls ?? [])
assert(calls.some((c) => c.function === 'shell::exec' && !('worked' in c)))
assert(!JSON.stringify(calls).includes('"command"'))
await fn('harness::stop', { session_id: held })
const stopped = val(await tool('iii_chat_wait', { chat_id: held, wait_ms: 15000 }))
step('after a stop', stopped)
assert.equal(stopped.state, 'stopped')
assert(!('note' in needs), needs.note)
}

async function longOne() {
const long = (await fn('harness::send', { message: 'a long text', ...model })).session_id
let story
do story = val(await tool('iii_chat_wait', { chat_id: long })); while (story.state === 'still_working')
assert(story.reply.length > 5000 && /Part 60\./.test(story.reply) && !('reply_truncated' in story), 'the whole reply')
const cut = val(await tool('iii_chat_read', { chat_id: long, max_chars: 1000 })).messages.at(-1)
let text = cut.text, at = cut.next_text_offset
assert(at)
while (at) { const more = val(await tool('iii_chat_read', { chat_id: long, entry_id: cut.entry_id, text_offset: at, max_chars: 5000 })).messages[0]; text += more.text; at = more.next_text_offset }
assert.match(text, /Part 60\./)
}
await Promise.all([slowOne(), heldOne(), longOne()])

const chats = val(await tool('iii_chat_list', { project_id: project.id }))
step('chats of the project', chats)
assert.deepEqual(new Set(chats.chats.map((c) => c.chat_id)), new Set([slow, held]))
assert(chats.chats.every((c) => c.project_id === project.id && !('metadata' in c)))
const page = val(await tool('iii_chat_list', { limit: 1 }))
const rest = val(await tool('iii_chat_list', { limit: 1, cursor: page.next_cursor }))
assert.notEqual(page.chats[0].chat_id, rest.chats[0].chat_id)

const nobody = await tool('iii_chat_read', { chat_id: 's_nobody' })
step('an unknown chat', nobody)
assert(nobody.err && nobody.text === 'no chat has the id `s_nobody`')
await new Promise((r) => setTimeout(r, 1000))
const observers = JSON.stringify(await fn('engine::observers::list', {}))
const left = observers.split('mcp-server::observed').length - 1
step('observers the waits left behind', left)
assert.equal(left, 0)
console.log('\nALL PASSED')
