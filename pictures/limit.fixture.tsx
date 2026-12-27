import { createRoot } from 'react-dom/client'
import type { ComponentType, ReactNode } from 'react'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import meta, * as stories from '../src/components/chat/LimitCard.stories'
import { SystemNotice } from '../src/components/chat/SystemNotice'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'

const Card = (meta as unknown as { component: ComponentType<object> }).component
const args = (meta as unknown as { args: object }).args
const card = (name: keyof typeof stories) => <Card {...args} {...((stories[name] as { args?: object }).args ?? {})} />
const failed = (tone: string, details: object) => (
  <SystemNotice message={{ id: tone, role: 'system', kind: 'turn-failure', tone, content: 'The provider refused the request.', technicalDetails: details, createdAt: 0 } as never} />
)
const parts: Record<string, () => ReactNode> = {
  'limit-global': () => card('FollowsGlobal'),
  'limit-waiting': () => card('WaitingForGlobal'),
  'limit-no-room': () => card('NoAccountWithRoom'),
  'limit-side-chat': () => card('SideChat'),
  overflow: () => failed('error', { code: 'harness.context_overflow', class: 'llm.context_overflow', provider: 'llamacpp', model: 'ggml-org/gemma-4-12B-it-GGUF:Q8_0' }),
  refused: () => failed('error', { code: 'provider_error', class: 'llm.auth', provider: 'anthropic', model: 'claude', status: 401 }),
}
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div className="flex flex-col gap-6 p-4">
      {Object.entries(parts).map(([name, draw]) => (
        <div key={name}><div className="mb-1 text-xs text-ink-faint">{name}</div><div data-part={name} className="max-w-xl">{draw()}</div></div>
      ))}
    </div>
  </TooltipProvider>,
)
