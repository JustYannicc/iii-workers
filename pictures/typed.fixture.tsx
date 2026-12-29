import { ViewsDropdown } from '../../../packages/traces-ui/src/components/ViewsDropdown'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AddEngineDialog } from '../src/components/engine/AddEngineDialog'
import { Dialog, DialogContent, DialogTitle } from '../src/components/shadcn/dialog'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { CodeEditor } from '../src/components/ui/CodeEditor'
import '../src/index.css'
const none = () => {}
function Engine() { const [open, set] = useState(false); return <><button type="button" id="open" onClick={() => set(true)}>Open</button><AddEngineDialog open={open} onOpenChange={set} /></> }
function Code() {
  const [open, set] = useState(false), [text, change] = useState('{}')
  return <><button type="button" id="open" onClick={() => { change('{}'); set(true) }}>Open</button><Dialog open={open} onOpenChange={set}><DialogContent><DialogTitle>Import</DialogTitle><CodeEditor value={text} onChange={change} language="json" aria-label="JSON" /><output data-text="">{text}</output></DialogContent></Dialog></>
}
const View = () => <ViewsDropdown views={[]} activeViewId={null} activeModified={false} onSelectView={none} onSaveNew={none} onUpdateActive={none} onRenameActive={none} onDeleteActive={none} />
const part = { engine: Engine, code: Code, view: View }[location.hash.slice(1)] as () => React.ReactNode
const Part = part
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div data-part="" className="p-4"><Part /></div></TooltipProvider>)
