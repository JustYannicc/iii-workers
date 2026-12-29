import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RichComposerFromProps } from '../src/components/chat/composer/tiptap/like-classic/props.fixture'
import { composerControlNodes } from '../src/components/chat/composer/worker-controls'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { ScopedExtension } from '../src/lib/ui-loader'
import { createJudgeSessionControl } from '../../../judge/ui/src/session'
import '../src/index.css'
import '../../../judge/ui/styles.css'

const noop = () => {}
const MODEL = 'anthropic::claude-sonnet-5-6'
const iii = {
  browserId: 'b1',
  on: () => noop,
  observe: () => noop,
  call: async (id: string, payload?: { id?: string }) => {
    if (id === 'engine::functions::list')
      return { functions: ['typesafe', 'semif'].flatMap((p) => ['evaluate', 'status'].map((f) => ({ function_id: `judge-${p}::${f}`, worker_name: `judge-${p}` }))) }
    const own = /^(judge(?:-[a-z]+)?)::configuration-id$/.exec(id)
    if (own) return { id: own[1] }
    if (id === 'configuration::get') return payload?.id === 'judge' ? { value: { provider: 'typesafe' } } : { value: { model: 'jev-latest' } }
    if (id.endsWith('::status')) return { configured: !(window as never as { broken?: boolean }).broken, reason: 'no key' }
    return {}
  },
}
const Own = createJudgeSessionControl(iii as never)
// In the wrapper every worker's control gets, or its own styles don't apply.
const Judge = (props: never) => (
  <ScopedExtension scope="judge" path="page.js">
    <Own {...(props as object as Parameters<typeof Own>[0])} />
  </ScopedExtension>
)

function Chat({ id }: { id: string }) {
  const [metadata, setMetadata] = useState<Record<string, unknown>>({})
  const [bank, setBank] = useState<string | null>(null)
  return (
    <RichComposerFromProps
      sessionId={id}
      composerId={id}
      model={MODEL}
      modelOptions={[{ id: MODEL, label: 'Claude Sonnet 5.6' }]}
      permissionMode="manual"
      thinkingLevel="default"
      showMemoryBank
      memoryBank={bank}
      onMemoryBankChange={setBank}
      composerControls={composerControlNodes(
        [{ id: 'judge-provider', label: 'Decision model', render: Judge }] as never,
        { sessionId: id, isStreaming: false, metadata, setMetadata: (patch: Record<string, unknown>) => setMetadata((m) => ({ ...m, ...patch })) } as never,
      ).footer}
      onModelChange={noop}
      onThinkingLevelChange={noop}
      onPermissionModeChange={noop}
      onSubmit={noop}
    />
  )
}
const root = createRoot(document.getElementById('root') as HTMLElement)
Object.assign(window, {
  show: (id: string, width: number) =>
    root.render(
      <TooltipProvider>
        <div className="conversation-surface" style={{ width, margin: '330px auto 0' }}>
          <Chat key={id} id={id} />
        </div>
      </TooltipProvider>,
    ),
})
