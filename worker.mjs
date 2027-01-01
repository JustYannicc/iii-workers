// A made-up worker that offers two looks for an empty chat: one that works, one that throws below the message box.
import { registerWorker } from 'iii-sdk'
const FILES = {
  'page.js': ['script', `export default function setup({ looks, importModule }) {
  looks.offer('empty-chat', { id: 'harbour', title: 'Harbour', description: 'Big tiles, two in a row.', load: () => importModule('look-try/harbour.js') })
  looks.offer('empty-chat', { id: 'broken', title: 'Broken', load: () => importModule('look-try/broken.js') })
}`],
  'harbour.js': ['module', `import { createElement as h } from 'react'
export default ({ place, narrow, rows, Question, Row }) => place === 'above'
  ? h('div', { 'data-harbour': '' }, h(Question))
  : h('div', { style: { display: 'grid', gridTemplateColumns: narrow ? '1fr' : '1fr 1fr 1fr', gap: 10 } }, rows.map((row) =>
      h(Row, { key: row.id, id: row.id, style: { cursor: 'pointer', padding: '18px 16px', borderRadius: 16, border: '1px solid var(--color-edge)', background: 'var(--color-card)', fontSize: 15 } }, '→ ' + row.title)))`],
  'broken.js': ['module', `import { createElement as h } from 'react'
export default ({ place, Question }) => { if (place === 'below') throw new Error('made to break'); return h('div', { 'data-broken': '' }, h(Question)) }`],
}
const iii = registerWorker(process.env.III_URL, { workerName: 'look-try', workerDescription: 'Made-up looks for an empty chat.' })
iii.registerFunction('look-try::ui-content', async ({ path }) => ({ content: FILES[path.replace('look-try/', '')][1], content_type: 'text/javascript' }), {
  description: 'Serves the made-up looks.', metadata: { internal: true },
  request_format: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  response_format: { type: 'object', properties: { content: { type: 'string' }, content_type: { type: 'string' } }, required: ['content', 'content_type'] },
})
for (const file of ['harbour.js', 'broken.js', 'page.js']) iii.observe({ function_id: 'ade::ui::asset', args: { kind: FILES[file][0], path: `look-try/${file}` } }, 'look-try::ui-content')
process.once('SIGINT', async () => { await iii.shutdown(); process.exit(0) })
