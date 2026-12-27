import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { EmailPrompt } from '../src/components/EmailPrompt'
import { ShortcutsDialog } from '../src/components/ShortcutsDialog'
import '../src/index.css'
localStorage.setItem('iii-email-prompt', JSON.stringify({ status: 'pending', activeMs: 3600000, snoozeUntil: 0 }))
const show = new URLSearchParams(location.search).get('show')
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>{show === 'shortcuts' ? <ShortcutsDialog open onOpenChange={() => {}} /> : <EmailPrompt />}</TooltipProvider>,
)
