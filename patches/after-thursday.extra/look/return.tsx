import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { LexicalShell } from '../src/components/chat/LexicalShell'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'
const w = window as unknown as { sent: number; text: string }
w.sent = 0
w.text = ''
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div className="p-4">
      <LexicalShell clearToken={0} onChange={(t: string) => { w.text = t }} onSubmit={() => { w.sent += 1 }} placeholder="Message" />
    </div>
  </TooltipProvider>,
)
