// A chat that links a pull request behind other words is found by the pull request, in the running stack.
const { execFileSync } = require('node:child_process')
const D = process.argv[2]
const call = (id, payload) => {
  const out = execFileSync(`${D}/bin/iii`, ['call', id, '-n', 'try-everything', '--engine', 'ws://127.0.0.1:18134', '--json', JSON.stringify(payload)], { encoding: 'utf8' })
  return out.trim() ? JSON.parse(out) : null
}
const made = call('session::create', { title: 'Paging the orders', kind: 'user' })
const id = made.session_id ?? made.meta?.session_id
const at = Date.now()
call('session::append-many', { session_id: id, messages: [
  { role: 'user', content: [{ type: 'text', text: 'Is it filed?' }], timestamp: at },
  { role: 'assistant', content: [{ type: 'text', text: 'Yes: [the paging](https://github.com/acme/harbour-shop/pull/2616).' }], model: 'made-up-model', provider: 'llamacpp', stop_reason: 'end', timestamp: at + 1, usage: { input: 1, output: 1, cache_read: 0, cache_write: 0 } },
] })
let bad = 0
for (const query of ['#2616', 'acme/harbour-shop#2616', 'https://github.com/acme/harbour-shop/pull/2616']) {
  const found = JSON.stringify(call('session::search', { query })).includes(id)
  console.log(found ? 'found' : 'NOT FOUND', query)
  if (!found) bad = 1
}
if (JSON.stringify(call('session::search', { query: '#2617' })).includes(id)) { console.log('FOUND BY ANOTHER NUMBER'); bad = 1 }
process.exit(bad)
