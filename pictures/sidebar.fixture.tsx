import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { WorkerSidebar } from '../src/pages/Workers/components/WorkerSidebar'
import '../src/index.css'
import '../src/pages/Workers/workers.css'
const item = (name: string) => ({ name, state: 'ready', source: null, detail: '1.4.0', failed: false })
const groups = [{ id: 'registry', label: 'Registry', items: ['browser', 'cron', 'database', 'harness', 'memory'].map(item) }]
function Side({ narrow, loaded, start }: { narrow?: boolean; loaded: boolean; start: string }) {
  const [query, setQuery] = useState(start), [picked, pick] = useState('project')
  const field = useRef<HTMLInputElement>(null), list = useRef<HTMLElement>(null)
  return <div className="wk-surface font-inter"><div className="wk-sidebar h-80 w-72 border border-border" data-narrow={narrow ? '' : undefined} data-picked={picked}>
    <WorkerSidebar {...({ loaded, composed: true, groups, query, onQueryChange: setQuery, selection: picked, onSelect: pick, project: { ready: 5, total: 5, updates: 0, failing: 0 }, flags: () => ({ update: null, dirty: false, awaiting: false }), filterRef: field, listRef: list } as never)} />
  </div></div>
}
const parts = { side: <Side loaded start="" />, typed: <Side loaded start="da" />, narrow: <Side narrow loaded start="" />, loading: <Side loaded={false} start="" /> }
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div className="flex flex-wrap gap-6 p-4">{Object.entries(parts).map(([name, part]) => <div key={name}><div className="mb-1 text-xs text-ink-faint">{name}</div><div data-part={name}>{part}</div></div>)}</div></TooltipProvider>)
