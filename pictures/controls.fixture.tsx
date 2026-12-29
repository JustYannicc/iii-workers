import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { Checkbox } from '../src/components/ui/Checkbox'
import { Switch } from '../src/components/ui/Switch'
import '../src/index.css'
const none = () => {}
const states = [['off', {}], ['on', { defaultChecked: true }], ['off, disabled', { disabled: true }], ['on, disabled', { defaultChecked: true, disabled: true }], ['on, read-only', { defaultChecked: true, readOnly: true }]] as const
const parts = {
  switch: <div className="flex flex-wrap gap-6">{states.map(([name, p]) => <div key={name} className="flex items-center gap-2 text-sm"><Switch aria-label={name} {...p} onChange={none} />{name}</div>)}</div>,
  checkbox: <div className="flex flex-wrap gap-6">{states.map(([name, p]) => <Checkbox key={name} label={name} {...p} onChange={none} />)}<Checkbox label="some" checked={false} indeterminate onChange={none} /><Checkbox aria-label="bare" defaultChecked onChange={none} /></div>,
}
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div className="flex flex-col gap-6 p-4">{Object.entries(parts).map(([name, part]) => <div key={name}><div className="mb-1 text-xs text-ink-faint">{name}</div><div data-part={name}>{part}</div></div>)}</div></TooltipProvider>)
