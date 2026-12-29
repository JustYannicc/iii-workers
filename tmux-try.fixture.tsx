import { useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/index.css'
import '../../../tmux/ui/styles.css'
import { createApi } from '../../../tmux/ui/src/lib/api'
import { createOutputRouter } from '../../../tmux/ui/src/lib/output-router'
import { TerminalView } from '../../../tmux/ui/src/page/TerminalView'
import { useTmuxTerminal as now } from '../../../tmux/ui/src/page/use-terminal'
import { useTmuxTerminal as before } from '../../../tmux/ui/src/page/use-terminal-before'
const useTmuxTerminal: typeof now = location.search.includes('before') ? (before as any) : now
const w = window as any
const listeners: ((e: unknown) => void)[] = []
w.output = (event: unknown) => listeners[0]?.(event)
w.modules = 0
const iii: any = {
  browserId: 'b1',
  on: (_: string, l: (e: unknown) => void) => { listeners.unshift(l); return () => undefined },
  addConnectionStateListener: () => () => undefined,
  call: async (fn: string, payload: unknown) => { const a = await w.pty(fn, payload); if (a?.error) throw new Error(a.error); return a },
}
const host: any = { iii, importModule: async () => { w.modules++; return import('../../../tmux/ui/xterm') } }
if (location.search.includes('light')) document.documentElement.setAttribute('data-theme', 'light')
const router = createOutputRouter(iii)
const target = { session: '$0' }
function App() {
  const api = useMemo(() => createApi(iii), [])
  const terminal = useTmuxTerminal({ host, api, router, target })
  w.focusTerminal = terminal.focus
  w.reconnect = () => terminal.reconnect()
  w.grid = `${terminal.cols}x${terminal.rows}`
  return <div data-iii-ui="tmux" style={{ height: '100dvh', display: 'flex' }}><TerminalView terminal={terminal} sessionName="try" windowLabel="0" live empty={null} onReconnect={() => terminal.reconnect()} /></div>
}
createRoot(document.getElementById('root') as HTMLElement).render(<App />)
