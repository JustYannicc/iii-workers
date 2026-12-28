import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { DeleteFileView } from '../src/components/chat/coder/DeleteFileView'
import { InfoView } from '../src/components/chat/coder/InfoView'
import { MoveView } from '../src/components/chat/coder/MoveView'
import { LockedBadge } from '../src/components/chat/coder/entryShared'
import { FooterPill, Terminal } from '../src/components/chat/sandbox/terminal/Terminal'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'
const long = '/workspace/shop/packages/storefront/src/components/checkout/payment-methods/CreditCardForm.stories.tsx'
const info = { base_paths: ['/workspace/shop'], primary_root: '/workspace/shop', batch_read_budget_bytes: 1048576, max_output_bytes: 262144, max_read_bytes: 1048576, max_write_bytes: 1048576, default_exclude_globs: ['**/node_modules/**'], non_accessible_globs: ['**/.env'], list_default_page_size: 100, list_max_page_size: 1000, search_default_max_line_bytes: 2000, search_default_max_matches: 200, search_response_budget_bytes: 262144, tree_default_depth: 3, tree_per_folder_limit: 100, version: '1.0.0' }
const C = (V: unknown, props: object) => { const View = V as (p: object) => ReactNode; return <View running={false} preview={false} {...props} /> }
const parts: Record<string, () => ReactNode> = {
  delete: () => C(DeleteFileView, { input: { paths: [long, 'README.old.md'] }, output: { results: [{ path: long, success: true, removed: true }, { path: 'README.old.md', success: true, removed: false }] } }),
  move: () => C(MoveView, { input: { files: [{ from: long, to: long.replace('stories', 'spec') }] }, output: { results: [{ from: long, to: long.replace('stories', 'spec'), success: false, moved: false, error: { code: 'C217', message: `${long} already exists; pass overwrite=true to replace it` } }] } }),
  info: () => C(InfoView, { input: {}, output: info }),
  terminal: () => <Terminal command="npm test" running={false} footer={<><FooterPill tone="accent">exit 0</FooterPill><FooterPill>1.24 s</FooterPill></>}><pre className="p-3 font-mono text-xs">12 passed</pre></Terminal>,
  locked: () => <LockedBadge />,
}
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div className="flex flex-col gap-6 p-4">{Object.entries(parts).map(([name, draw]) => <div key={name}><div className="mb-1 text-xs text-ink-faint">{name}</div><div data-part={name} className="max-w-xl">{draw()}</div></div>)}</div></TooltipProvider>)
