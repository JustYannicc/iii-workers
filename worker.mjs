// A made-up worker that offers three looks for messages: one that works, one that hides the words, one that throws at an answer.
import { registerWorker } from 'iii-sdk'
const FILES = {
  'page.js': ['script', `export default function setup({ looks, importModule }) {
  looks.offer('chat-message', { id: 'cards', title: 'As cards', description: 'Each message on a card.', author: 'beside', load: () => importModule('look-try/cards.js') })
  looks.offer('chat-message', { id: 'hides', title: 'Hides the words', load: () => importModule('look-try/hides.js') })
  looks.offer('chat-message', { id: 'broken', title: 'Broken', load: () => importModule('look-try/broken.js') })
}`],
  // It leaves out the row below the words.
  'cards.js': ['module', `import { createElement as h } from 'react'
export default ({ from, Body, Files }) => h('div', { 'data-card': from, style: { padding: 12, borderRadius: 12, border: '1px solid var(--color-edge)' } }, h('b', null, 'Card'), h(Body), h(Files))`],
  'hides.js': ['module', `import { createElement as h } from 'react'
export default ({ Body }) => h('div', null, 'Nothing to see', h('div', { style: { height: 0, overflow: 'hidden' } }, h(Body)))`],
  'broken.js': ['module', `import { createElement as h } from 'react'
export default ({ from, Body }) => { if (from === 'agent') throw new Error('made to break'); return h(Body) }`],
}
const iii = registerWorker(process.env.III_URL, { workerName: 'look-try', workerDescription: 'Made-up looks for messages.' })
iii.registerFunction('look-try::ui-content', async ({ path }) => ({ content: FILES[path.replace('look-try/', '')][1], content_type: 'text/javascript' }), {
  description: 'Serves the made-up looks.', metadata: { internal: true },
  request_format: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  response_format: { type: 'object', properties: { content: { type: 'string' }, content_type: { type: 'string' } }, required: ['content', 'content_type'] },
})
for (const file of ['cards.js', 'hides.js', 'broken.js', 'page.js']) iii.observe({ function_id: 'ade::ui::asset', args: { kind: FILES[file][0], path: `look-try/${file}` } }, 'look-try::ui-content')
process.once('SIGINT', async () => { await iii.shutdown(); process.exit(0) })
