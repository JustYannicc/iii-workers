import { createRoot } from 'react-dom/client'
import { CommandPalette } from '../src/components/CommandPalette'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import '../src/index.css'
const none = () => {}
const e = (id: string, kind: string, title: string, more = {}) => ({ id, kind, title, run: none, ...more })
const entries = [e('p1', 'page', 'Kanban', { detail: 'Tickets and plans', meta: 'Page' }), e('p2', 'page', 'Database', { detail: 'Tables and rows of the shop', meta: 'Page' }), e('c1', 'chat', 'Fix the checkout page', { meta: '2h' }), e('c2', 'chat', 'A very long name of a chat that has to be cut off at the end of its row', { meta: 'Yesterday' }), e('a1', 'action', 'New chat', { shortcut: 'mod+n' }), e('w1', 'worker', 'browser', { detail: '1.4.0', keywords: ['connected'] })]
const readInventory = async () => ({ workers: [], functions: [] })
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div data-part="palette" className="h-10 w-10"><CommandPalette {...({ open: true, onClose: none, localEntries: entries, onOpenWorker: none, onOpenFunction: none, readInventory } as never)} /></div></TooltipProvider>)
