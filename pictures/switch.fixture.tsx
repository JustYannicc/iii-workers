import { type ComponentProps, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Switch } from '../src/components/shadcn/switch'
import '../src/index.css'
function One({ name, start = false, ...props }: { name: string; start?: boolean } & Record<string, unknown>) {
  const [on, set] = useState(start)
  return <div className="flex h-16 items-center gap-6 text-sm"><Switch {...(props as ComponentProps<typeof Switch>)} aria-label={name} checked={on} onCheckedChange={set} />{name}</div>
}
createRoot(document.getElementById('root') as HTMLElement).render(<div data-part="" className="p-6"><One name="default off" /><One name="default on" start /><One name="small off" size="sm" /><One name="small on" size="sm" start /><One name="small disabled" size="sm" start disabled /></div>)
