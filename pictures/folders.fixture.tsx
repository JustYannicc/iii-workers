import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { FolderBrowser } from '../src/components/chat/FolderBrowser'
import { MemoryChip } from '../src/components/chat/MemoryChip'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'

const none = () => {}
const parts: Record<string, () => ReactNode> = {
  'memory-chip': () => <div className="h-72"><MemoryChip memory={{ bank: 'shop', memories: 2, memoryIds: ['m1', 'm2'], memoryBanks: ['shop', 'shop'], rules: 1, semantic: true }} /></div>,
  'folders-wide': () => <div className="flex h-96 w-[46rem] max-w-full flex-col rounded-xl ring-1 ring-dialog-edge"><FolderBrowser wide keyboard busy={false} error={null} onUse={none} onCancel={none} /></div>,
}
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div className="flex flex-col gap-6 p-4">
      {Object.entries(parts).map(([name, draw]) => (
        <div key={name}><div className="mb-1 text-xs text-ink-faint">{name}</div><div data-part={name}>{draw()}</div></div>
      ))}
    </div>
  </TooltipProvider>,
)
