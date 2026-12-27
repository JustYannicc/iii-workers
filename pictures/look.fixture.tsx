import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { ContextUsage } from '../src/components/chat/ContextUsage'
import { EmailPrompt } from '../src/components/EmailPrompt'
import { ShortcutsDialog } from '../src/components/ShortcutsDialog'
import '../src/index.css'
localStorage.setItem('iii-email-prompt', JSON.stringify({ status: 'pending', activeMs: 3600000, snoozeUntil: 0 }))
const show = new URLSearchParams(location.search).get('show')
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>{show === 'context' ? <div className="@container flex h-9 justify-end p-2"><ContextUsage {...({ messages: [], reported: { total: 142000, usable: 200000, free: 58000 } } as never)} /></div> : show === 'shortcuts' ? <ShortcutsDialog open onOpenChange={() => {}} /> : <EmailPrompt />}</TooltipProvider>,
)
