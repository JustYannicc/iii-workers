import { createRoot } from 'react-dom/client'
import { createAskRenderer } from '../../../harness/ui/src/ask'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import '../src/index.css'
import '../../../harness/ui/styles.css'

const ids = { session_id: 's1', question_id: 'q1', turn_id: 't1' }
const card = { label: 'orchard token', reason: 'Publishes the made-up package.', fields: [{ name: 'ORCHARD_TOKEN', label: 'orchard token', secret: true, optional: false }] }
const target = { request_id: 'req_0123456789abcdef', reader: 'ide', command: { command: 'sh', args: ['publish.sh'], cwd: '/work/orchard' }, expires_at: Date.now() + 600_000 }
const call = async (id: string) =>
  id === 'harness::ask::list' ? { entries: [{ ...ids, state: 'open', asked_at: Date.now(), secret: card }] }
  : id === 'harness::ask::secret-card' ? target
  : id === 'secrets::once::status' ? { state: 'unknown' }
  : id === 'secrets::list' ? { once_from: true, secrets: [{ name: 'ORCHARD_TOKEN', ref: 'secret://ORCHARD_TOKEN', store: 'vault', consumers: [] }] }
  : id === 'session::get' ? { meta: { session_id: 's1', title: 'Orchard', harness: 'iii' } }
  : id === 'harness::harnesses::list' ? { harnesses: [{ id: 'iii', name: 'iii' }] } : {}
const iii = { browserId: 'tab', call, on: () => () => {}, observe: () => () => {}, addConnectionStateListener: (f: (s: string) => void) => { f('connected'); return () => {} } }
const message = { id: 'm', role: 'function-call', functionId: 'harness::ask::secret', output: { content: [], details: { status: 'awaiting_answer', ...ids, secret: card } } }
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <section data-chat-session-id="s1" className="conversation-surface">
      <div id="shot" data-iii-ui="harness" style={{ width: 440, padding: 16 }}>{createAskRenderer({ iii } as never).tryRender(message as never)}</div>
    </section>
  </TooltipProvider>,
)
