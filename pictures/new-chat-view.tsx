import { ChatView } from '../src/components/chat/ChatView'
import type { ChatBackend } from '../src/lib/backend'
import type { Conversation } from '../src/types/chat'

const chat: Conversation = { id: 'c1', title: 'New chat', model: null, hydrated: true, draft: true, messages: [], createdAt: 1, updatedAt: 1 }
const never = () => {}
export const NewChat = () => (
  <div className="flex h-screen flex-col bg-background">
    <ChatView
      conversation={chat} backend={{ id: 'mock' } as ChatBackend} modelOptions={[]} catalogLoading={false}
      onUpdateModel={never} onUpdateThinkingLevel={never} onUpdateWorkingDir={never} onAppendMessage={never as never}
      onPatchMessage={never as never} onCompactConversation={never as never}
    />
  </div>
)
