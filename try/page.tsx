import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { RichComposerFromProps } from '@/components/chat/composer/tiptap/like-classic/props.fixture'
import '@/index.css'

/** The rich box alone on a page: what it reports and sends is kept in `said`. */
const said = { text: '', files: [] as string[], sent: [] as { text: string; files: string[] }[] }
Object.assign(window, { said })
const names = (list: { name: string }[]) => list.map((a) => a.name)
const nothing = () => {}
const files = ['src/apple.ts', 'src/pear.ts'].map((path) => ({ path, name: path.slice(4), dir: 'src', kind: 'file' }))

createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <textarea id="plain" aria-label="plain" rows={6} style={{ width: 600, border: '1px solid' }} />
    <div style={{ width: 640, marginTop: 200 }}>
      <RichComposerFromProps
        model={'made-up::model' as never}
        modelOptions={[]}
        permissionMode="manual"
        thinkingLevel="default"
        onModelChange={nothing}
        onThinkingLevelChange={nothing}
        onPermissionModeChange={nothing}
        slashCommands={[{ command: '/tidy', description: 'Tidy up', run: nothing }] as never}
        searchFiles={(async () => files) as never}
        onTextChange={(text) => { said.text = text }}
        onAttachmentsChange={(list) => { said.files = names(list) }}
        onSubmit={({ text, attachments }) => { said.sent.push({ text, files: names(attachments) }) }}
      />
    </div>
  </TooltipProvider>,
)
