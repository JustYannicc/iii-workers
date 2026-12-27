import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/lib/crypto-polyfill'
import { Message } from '../src/components/chat/Message'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import type { Message as MessageType } from '../src/types/chat'
import '../src/components/chat/conversation-design.css'
import '../src/components/chat/tool-group.css'
import '../src/index.css'

const createdAt = Date.UTC(2026, 0, 1, 9)
const never = async () => {}
let count = 0
const id = () => `m${++count}`

export const says = (content: string) => ({ id: id(), role: 'user', content, createdAt })
export const reply = (content: string) => ({ id: id(), role: 'assistant', content, createdAt })
export const asks = () => ({
  id: id(), role: 'function-call', functionId: 'fs::delete', functionCallId: 'c1', sessionId: 's1',
  input: { path: '/tmp/scratch', recursive: true }, pendingApproval: true, createdAt,
})

export function Chat({ messages }: { messages: object[] }) {
  return (
    <div className="chat-picture-ground relative flex min-h-screen bg-background">
      <section className="conversation-transcript @container min-w-0 flex-1 p-4 @2xl:p-6">
        <div className="chat-message-stack mx-auto flex flex-col gap-y-6">
          {(messages as unknown as MessageType[]).map((message) => (
            <div key={message.id}>
              <Message message={message} onResolveApproval={never} />
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}

export const Rows = ({ children }: { children: ReactNode }) => (
  <div className="mx-auto max-w-3xl bg-background p-6">
    <ul className="min-w-0 list-none border-y border-border [&>*+*]:border-t [&>*+*]:border-border">{children}</ul>
  </div>
)

const root = createRoot(document.getElementById('root') as HTMLElement)
export function offer(scenes: Record<string, () => ReactNode | Promise<ReactNode>>) {
  Object.assign(window, {
    scenes: Object.keys(scenes),
    show: async (name: string) => {
      const made = await scenes[name]()
      root.render(<TooltipProvider key={name}>{made}</TooltipProvider>)
      await document.fonts.ready
    },
    mode: (theme: string) => {
      localStorage.setItem('iii-theme', theme)
      document.documentElement.dataset.theme = theme
      document.documentElement.style.colorScheme = theme
    },
  })
}
