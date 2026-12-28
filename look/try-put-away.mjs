// "And then put the chat away", on a real engine with iii's own workers: only the model is made up.
import { execFile } from 'node:child_process'
const engine = `ws://127.0.0.1:${process.env.ENGINE_PORT}`
const raw = (fn, args) => new Promise((done) => execFile(process.env.III_BIN, ['call', '--engine', engine, fn, '--json', JSON.stringify(args)], { timeout: 30_000, maxBuffer: 1 << 26 }, (e, out, err) => { if (e) return done({ refused: String(err || out || e.message).replace(/\s+/g, ' ').slice(0, 300) }); try { done(JSON.parse(out)) } catch { done({ refused: `no JSON: ${out.slice(0, 200)}` }) } }))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(66), JSON.stringify(v)?.slice(0, 420)); return ok }
const model = (await raw('router::models::list', {})).models.find((m) => /astra/.test(m.id))
const AWAY = 'call harness::archive-after-turn {}'
const allow = ['harness::archive-after-turn', 'harness::observe', 'harness::unobserve', 'state::on-changed', 'session::get', 'made::up']
let n = 0
const make = (id) => raw('session::ensure', { session_id: id, title: id, metadata: { surface: 'console', title_manual: true, model: `${model.provider}::${model.id}` } })
const send = (id, message) => raw('harness::send', { session_id: id, message, model: model.id, provider: model.provider, options: { functions: { allow } }, idempotency_key: `k-${n++}` })
const entries = async (id) => (await raw('session::messages', { session_id: id, include_custom: true, limit: 200 })).messages ?? []
const lines = (all) => all.filter((e) => e.custom?.data?.reason === 'archive-after-turn').map((e) => ({ says: e.custom.data.message, by: e.custom.data.by }))
const archived = async (id) => typeof (await raw('session::get', { session_id: id })).meta?.metadata?.archived_at === 'number'
/** Until the chat has `count` lines about it, or nothing comes for 25 s. */
const said = async (id, count = 1) => { for (let i = 0; i < 50; i++) { const found = lines(await entries(id)); if (found.length >= count) { await wait(400); return lines(await entries(id)) } await wait(500) } return lines(await entries(id)) }
const text = (e) => (Array.isArray(e.message?.content) ? e.message.content.map((c) => c.text ?? '').join(' ') : '')
/** Until the chat has `count` function results. */
const settled = async (id, count) => { for (let i = 0; i < 50; i++) { if ((await entries(id)).filter((e) => e.message?.function_id).length >= count) return wait(1500); await wait(500) } }
/** Everything the chat holds and how it stands, for a case that went wrong. */
const tell = async (id) => {
  for (const e of await entries(id)) console.log('      ', id, (e.message?.role ?? e.custom?.type ?? '?'), JSON.stringify(e.message ?? e.custom).slice(0, 500))
  console.log('      ', id, 'status', JSON.stringify(await raw('harness::status', { session_id: id })).slice(0, 900))
}
const one = async (name, id, run) => { try { await make(id); await run(id) } catch (e) { check(name, false, String(e.message).slice(0, 200)) } }

await Promise.all([
  one('put away', 'a-plain', async (id) => {
    await send(id, AWAY); const got = await said(id)
    check('nothing is open: it is archived, and says so once', (await archived(id)) && got.length === 1 && got[0].says === 'Put away, as you asked.' && got[0].by === 'person', got)
  }),
  one('a draft', 'a-draft', async (id) => {
    await raw('session::set-draft', { session_id: id, draft: 'And one more thing' }); await send(id, AWAY); const got = await said(id)
    check('something unsent: it stays', !(await archived(id)) && got.length === 1 && /unsent/.test(got[0].says), got)
  }),
  one('a side chat', 'a-side', async (id) => {
    await raw('session::ensure', { session_id: 'a-side-2', title: 'side', metadata: { surface: 'console', side_chat_of: id } }); await raw('session::set-draft', { session_id: 'a-side-2', draft: 'Half a question' })
    await send(id, AWAY); const got = await said(id); check('something unsent in a side chat: it stays', !(await archived(id)) && got.length === 1 && /side chat/.test(got[0].says), got)
  }),
  one('a failed step', 'a-failed', async (id) => {
    await send(id, `call made::up {}\n${AWAY}`); const got = await said(id)
    check('the last step failed: it stays', !(await archived(id)) && got.length === 1 && /last step/.test(got[0].says), got)
    await send(id, AWAY); const then = await said(id, 2); check('asked again in a new turn: archived', (await archived(id)) && then.length === 2 && then[1].says === 'Put away, as you asked.', then)
  }),
  // Set up in the same turn as the wish, and in a turn before it.
  ...['same', 'before'].map((when) => one('an observer', `a-watch-${when}`, async (id) => {
    const observe = 'call harness::observe {"function_id":"state::on-changed","filters":{"input.scope":{"$eq":"nobody"}},"label":"never"}'
    if (when === 'same') await send(id, `${observe}\n${AWAY}`)
    else { await send(id, observe); await settled(id, 1); await send(id, AWAY) }
    const got = await said(id)
    check(`it still watches something (${when} turn): it stays, and names it`, !(await archived(id)) && got.length === 1 && /still watches state::on-changed/.test(got[0].says), got) || await tell(id)
    const made = (await entries(id)).find((e) => e.message?.function_id === 'harness::observe'), binding = made?.message.details?.observer_id
    await send(id, `call harness::unobserve ${JSON.stringify({ id: binding })}\n${AWAY}`); const then = await said(id, 2)
    check(`the observer is gone (${when} turn): archived`, (await archived(id)) && then.length === 2, [binding, then]) || await tell(id)
  })),
  one('a direct call', 'a-direct', async () => { const got = await raw('harness::archive-after-turn', {}); check('nobody puts a chat away from outside', /only works inside an agent turn/.test(got.refused ?? ''), got) }),
])
// A message that comes at the very end: never put away under it.
const race = async (gap) => {
  const id = `r-${gap}`; await make(id); await send(id, AWAY)
  for (let i = 0; i < 200; i++) { const now = await raw('harness::status', { session_id: id }); if (['completed', 'done'].includes(now.status) || now.turn?.status === 'completed' || now.active === false) break; await wait(20) }
  await wait(gap); await send(id, 'And one more thing'); await wait(5000)
  const all = await entries(id), late = all.findIndex((e) => e.message?.role === 'user' && /one more thing/.test(text(e))), away = all.findIndex((e) => /^Put away/.test(e.custom?.data?.message ?? ''))
  check(`a message ${gap} ms after the turn: never put away under it`, late >= 0 && lines(all).length === 1 && (away < 0 || away < late), { late, away, line: lines(all)[0]?.says, archived: await archived(id) })
}
for (const gaps of [[0, 40, 80], [120, 200, 400]]) await Promise.all(gaps.map(race))
process.exit(bad ? 1 : 0)
