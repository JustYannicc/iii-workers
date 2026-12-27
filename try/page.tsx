import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { Composer } from '@/components/chat/Composer'
import { ConversationRow } from '@/components/sidebar/ConversationRow'
import { fixtureMentionRuntime } from '@/lib/mentions/fixtures'
import { setMentionRuntime } from '@/lib/mentions/runtime'
import '@/index.css'

/** The usual box beside two rows of the chat list: what it reports is in `said`. */
const said = { text: '', files: [] as { name: string; stored: boolean }[], sent: [] as string[], opened: [] as string[] }
Object.assign(window, { said })
setMentionRuntime(fixtureMentionRuntime)
const nothing = () => {}
const HERE = 'console-here', OTHER = 'console-7d1e'
const titles: Record<string, string> = { [HERE]: 'this chat', [OTHER]: 'investigate flaky login test' }
const shot = { id: 'shot', name: 'shot.txt', type: 'text/plain', size: 3, file: new File(['abc'], 'shot.txt', { type: 'text/plain' }), attachmentId: 'a_shot' }
const withFile = location.hash === '#file'

createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <div style={{ display: 'flex', gap: 24 }}>
      <div style={{ width: 260 }}>
        {[HERE, OTHER].map((id) => (
          <ConversationRow key={id} conversation={{ id, title: titles[id], model: null, messages: [], createdAt: 1, updatedAt: 1 } as never} active={id === HERE} onSelect={() => said.opened.push(id)} onRename={nothing} onRemove={nothing} onTogglePin={nothing} />
        ))}
        <textarea id="plain" aria-label="plain" rows={4} style={{ width: 240, border: '1px solid' }} />
      </div>
      <section data-chat-session-id={HERE} style={{ width: 600, paddingTop: 260 }}>
        <p id="words">an earlier message</p>
        <Composer
          model={'made-up::model' as never} modelOptions={[]} permissionMode="manual" thinkingLevel="default"
          onModelChange={nothing} onThinkingLevelChange={nothing} onPermissionModeChange={nothing}
          initialText={withFile ? 'look' : undefined} initialAttachments={withFile ? [shot] as never : undefined}
          onTextChange={(text) => { said.text = text }}
          onAttachmentsChange={(list) => { said.files = list.map((a) => ({ name: a.name, stored: Boolean(a.attachmentId) })) }}
          onSubmit={({ text }) => { said.sent.push(text) }}
          sessionId={HERE} chatTitle={(id) => titles[id]}
        />
      </section>
    </div>
  </TooltipProvider>,
)
