import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { Composer } from '../src/components/chat/Composer'
import '../src/index.css'
const nothing = () => {}
const sent: string[] = []
Object.assign(window, { sent })
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <Composer model="made-up::model" modelOptions={[]} permissionMode="manual" thinkingLevel="default"
      onModelChange={nothing} onThinkingLevelChange={nothing} onPermissionModeChange={nothing}
      onSubmit={({ text }: { text: string }) => void sent.push(text)} />
  </TooltipProvider>,
)
