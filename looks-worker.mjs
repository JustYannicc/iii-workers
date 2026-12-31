// A made-up worker that offers one theme, and nothing else.
import { registerWorker } from 'iii-sdk'
const iii = registerWorker(process.env.III_URL, { workerName: 'looks', workerDescription: 'One theme for the ADE console.' })
const PAGE = `export default function setup(host) {
  host.looks.offer('colors', {
    id: 'dusk', title: 'Dusk', description: 'A quiet evening.',
    look: { dark: { colors: { background: '#1a1626', primary: '#f2a65a', sidebar: '#231d33' } } },
  })
}`
iii.registerFunction('looks::ui-content', async () => ({ content: PAGE, content_type: 'text/javascript' }), {
  description: 'Serve the script that offers the theme.', metadata: { internal: true, trace_hidden: true },
  request_format: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  response_format: { type: 'object', properties: { content: { type: 'string' }, content_type: { type: 'string' } }, required: ['content', 'content_type'] },
})
iii.observe({ function_id: 'ade::ui::asset', args: { kind: 'script', path: 'looks/page.js' } }, 'looks::ui-content')
  .onStateChange((state, reason) => console.log(state, reason?.message ?? ''))
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await iii.shutdown(); process.exit(0) })
