// Shows a worker's built page with the console's own components and made-up data.
import * as Icons from '@iii-workers/icons'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import * as Lucide from 'lucide-react'
import * as React from 'react'
import * as JsxRuntime from 'react/jsx-runtime'
import * as ReactDOM from 'react-dom'
import * as ReactDOMClient from 'react-dom/client'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { buildConsoleApi } from '@/lib/console-api'
import './src/index.css'

const asked = new URLSearchParams(location.search).get('show') ?? 'runs'
const now = Date.now()
const min = 60_000
const run = (n: string, title: string, status: string, ago: number, done: number, steps: number, more = {}) => ({
  run_id: n, title, status, created_at: now - ago * min, done, steps, waiting_approval: false, paused: false, caller_session_id: 'chat_1', ...more,
})
const runs = [
  run('r_1', 'Release notes for version 2.4', 'awaiting_nodes', 4, 3, 5, { waiting_approval: true }),
  run('r_2', 'Research three libraries for charts and write a comparison with sources', 'running', 9, 1, 4, { caller_session_id: 'chat_2' }),
  run('r_3', 'Clean up old test data', 'running', 22, 2, 6, { paused: true, caller_session_id: null }),
  run('r_4', 'Translate the help pages', 'failed', 95, 2, 3, { result_error: 'The step "Check the links" ran out of time.', caller_session_id: 'chat_3' }),
  run('r_5', 'Haiku, then its translation', 'completed', 180, 2, 2),
  run('r_6', null as never, 'cancelled', 400, 0, 1, { caller_session_id: 'chat_2' }),
]
const node = (label: string, state: string, more = {}) => ({ label, state, ...more })
const details: Record<string, unknown> = {
  r_1: {
    run_id: 'r_1', status: 'awaiting_nodes', created_at: now - 4 * min, updated_at: now,
    nodes: { collect: 'done', group: 'done', write: 'done', publish: 'running', tell: 'pending' },
    node_details: {
      collect: node('Collect the changes', 'done', { depth: 0, started_at: now - 4 * min, finished_at: now - 3 * min }),
      group: node('Group them', 'done', { depth: 1, started_at: now - 3 * min, finished_at: now - 2.5 * min }),
      write: node('Write the notes', 'done', { depth: 2, started_at: now - 2.5 * min, finished_at: now - min }),
      publish: node('Publish them', 'running', { depth: 3, started_at: now - min, session_id: 'wf_1', waiting_approval: true }),
      tell: node('Tell the team', 'pending', { depth: 4 }),
    },
  },
}
const titles: Record<string, string> = { chat_1: 'Release 2.4', chat_2: 'Charts', chat_3: 'Help pages' }
const call = async (id: string, payload: Record<string, unknown> = {}) => {
  if (id === 'workflow::list-all') {
    if (asked === 'error') throw new Error('The engine did not answer in time.')
    if (asked === 'loading') return new Promise(() => {})
    return asked === 'empty' ? { runs: [], total: 0 } : { runs, total: 23, ...(asked === 'unknown' ? { approvals_unknown: true } : {}) }
  }
  if (id === 'workflow::status') return details[String(payload.run_id)] ?? null
  if (id === 'session::list') return { sessions: [] }
  if (id === 'session::get') return { meta: { title: titles[String(payload.session_id)] } }
  return null
}
const off = () => () => {}
const client = { browserId: 'tab', call, on: off, observe: off, addConnectionStateListener: off } as never
const api = buildConsoleApi(client)
;(window as never as Record<string, unknown>).__III_CONSOLE__ = { React, ReactDOM, ReactDOMClient, JsxRuntime, Icons, Lucide, api }

// As a blob: the dev server serves this built file, but does not let it be imported by its path.
const built = await (await fetch('/stand-page/page.js')).text()
const at = URL.createObjectURL(new Blob([built], { type: 'text/javascript' }))
const { default: setup } = await import(/* @vite-ignore */ at)
let Page: React.ComponentType<Record<string, unknown>> = () => null
const register = () => off()
setup({
  pages: { register: (page: { render: typeof Page }) => { Page = page.render; return () => {} } },
  functionCalls: { register },
  chat: { openConversation: () => {}, openDraft: () => {} }, iii: api.iii,
})
ReactDOMClient.createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={new QueryClient()}>
    <TooltipProvider>
      <div data-iii-ui="workflow" style={{ display: 'contents' }}>
        <Page visible panelSide="left" tabId="tab" onRequestClose={() => {}} />
      </div>
    </TooltipProvider>
  </QueryClientProvider>,
)
