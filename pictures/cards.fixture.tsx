import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { ErrorCard } from '../src/components/chat/sandbox/ErrorCard'
import { FetchPreview, FetchView } from '../src/components/chat/web/FetchView'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'

const request = { url: 'https://example.com/api/items', method: 'GET', headers: { accept: 'application/json' }, timeout_ms: 5000, follow_redirects: false }
const answer = { ok: true, status: 200, status_text: 'OK', headers: { 'content-type': 'application/json', etag: `W/"${'abc123'.repeat(14)}"`, 'cache-control': 'no-store', 'content-security-policy-report-only': "default-src 'self'" }, body: '{"items":[1,2,3]}', response_format: 'text', bytes_truncated: false }
const parts: Record<string, () => ReactNode> = {
  'error-full': () => <ErrorCard badge="Timeout" title="The command took too long" message="It was stopped after 30 seconds." category="execution" retryable metadata={[{ label: 'Command', value: 'npm test' }, { label: 'Exit code', value: '124' }]} guidance="Raise the limit, or run fewer tests at once." technicalDetails={'code: S200\nsignal: SIGTERM'} docsUrl="https://example.com/docs" output={<pre className="p-3 font-mono text-xs">running 12 tests…</pre>} />,
  'error-short': () => <ErrorCard badge="Error" title="Not found" message="There is no file with this name." metadata={[]} />,
  'web-request': () => <FetchPreview input={request} />,
  'web-answer': () => <FetchView {...({ input: request, output: answer, running: false } as never)} />,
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
