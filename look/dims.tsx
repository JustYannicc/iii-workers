import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { Checkbox } from '@/components/ui/Checkbox'
import { Input } from '@/components/ui/Input'
import '@/index.css'
import '../../../harness/ui/styles.css'

// The options of a question as harness/ui/src/ask/index.tsx draws them, skipped and not.
const theme = new URLSearchParams(location.search).get('theme') ?? 'dark'
document.documentElement.dataset.theme = theme
document.documentElement.classList.toggle('dark', theme !== 'light')
const none = () => {}
const Question = ({ skipped }: { skipped: boolean }) => (
  <div className="harness-ui-ask-q" data-skipped={skipped ? '' : undefined} data-look={skipped ? 'skipped' : 'open'} style={{ padding: 24, width: 420 }}>
    <div className="harness-ui-ask-options">
      {['Keep the old queue', 'Write a new one'].map((label, i) => (
        <div key={label} className="harness-ui-ask-option">
          <Checkbox className="harness-ui-ask-choice" label={label} checked={i === 0} disabled={skipped} onChange={none} />
          <span className="harness-ui-ask-desc">Edits stay in order</span>
        </div>
      ))}
      <div className="harness-ui-ask-option" data-other>
        <Checkbox className="harness-ui-ask-choice" label="Something else" checked disabled={skipped} onChange={none} />
        <div className="harness-ui-ask-other">
          <Input className="harness-ui-ask-other-input" value="Ask the team first" disabled={skipped} onChange={none} aria-label="Your own answer" />
        </div>
      </div>
    </div>
  </div>
)
const OnlyText = ({ skipped }: { skipped: boolean }) => (
  <div className="harness-ui-ask-q" data-skipped={skipped ? '' : undefined} data-look={skipped ? 'text-skipped' : 'text-open'} style={{ padding: 24, width: 420 }}>
    <div className="harness-ui-ask-options">
      <div className="harness-ui-ask-option" data-other>
        <Input className="harness-ui-ask-other-input" value="By Friday" disabled={skipped} onChange={none} aria-label="Your answer" />
      </div>
    </div>
  </div>
)
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider><div data-iii-ui="harness"><Question skipped={false} /><Question skipped /><OnlyText skipped={false} /><OnlyText skipped /></div></TooltipProvider>,
)
