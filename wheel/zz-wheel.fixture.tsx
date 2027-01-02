import { createRoot } from 'react-dom/client'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../src/components/shadcn/tooltip'
import {
  Tooltip as TraceTooltip,
  TooltipContent as TraceContent,
  TooltipProvider as TraceProvider,
  TooltipTrigger as TraceTrigger,
} from '../../../packages/traces-ui/src/ui/shadcn/tooltip'
import { Markdown } from '../src/lib/markdown'
import '../src/index.css'

const Hint = ({ kind }: { kind: string }) => {
  if (kind === 'traces')
    return (
      <TraceProvider>
        <TraceTooltip>
          <TraceTrigger render={<button type="button" />}>Open</TraceTrigger>
          <TraceContent side="bottom">Rename this chat</TraceContent>
        </TraceTooltip>
      </TraceProvider>
    )
  // A message's picture that only loads in its preview, as the chat draws it.
  if (kind === 'preview') return <Markdown>{'![Open](/home/me/shot.png)'}</Markdown>
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" />}>Open</TooltipTrigger>
      <TooltipContent side="bottom">
        {kind === 'own' ? (
          <div data-testid="inner" style={{ height: 40, overflowY: 'auto' }}>
            <div style={{ height: 400 }}>Rename this chat</div>
          </div>
        ) : (
          'Rename this chat'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
const root = createRoot(document.getElementById('root') as HTMLElement)
Object.assign(window, {
  show: (kind: string) =>
    root.render(
      <TooltipProvider key={kind}>
        <div data-testid="list" style={{ height: 300, width: 300, overflowY: 'auto' }}>
          <div style={{ height: 80 }} />
          <div style={{ paddingLeft: 90 }}><Hint kind={kind} /></div>
          {Array.from({ length: 60 }, (_, i) => <div key={i} style={{ height: 32 }}>Chat {i}</div>)}
        </div>
      </TooltipProvider>,
    ),
})
