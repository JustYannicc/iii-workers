import { createRoot } from 'react-dom/client'
import { SpawnPreview } from '../src/components/chat/harness/SpawnView'
import { KeyChoice } from '../src/components/secrets/KeyChoice'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { EnvironmentRow } from '../src/pages/Workers/environment-row'
import { EventLog } from '../src/stories/playground/EventLog'
import '../src/index.css'
import '../src/pages/Workers/workers.css'
const none = () => {}
const row = { key: 'SHOP_REGION', value: 'eu-central', secret: false, replacing: false, removed: false, isNew: false }
const rows = [row, { ...row, key: 'SHOP_API_KEY', value: '', secret: true }, { ...row, key: 'SHOP_MAIL_KEY', value: '', secret: true, replacing: true }, { ...row, key: 'OLD_SETTING', removed: true }, { ...row, key: 'NEW_NAME', value: 'first', isNew: true }]
const parts = {
  variables: <div className="wk-surface font-inter w-full">{rows.map((r) => <EnvironmentRow key={r.key} row={r as never} error={r.isNew ? 'This name is taken.' : undefined} onChange={none} onRemove={none} />)}</div>,
  key: <KeyChoice name="SHOP_API_KEY" detection={null} value={{ mode: 'paste', value: '' }} onChange={none} />,
  spawn: <SpawnPreview input={{ task: 'Check the shop page', model: 'example-model', options: { functions: { deny: ['shell::run'] } } }} />,
  log: <div className="flex h-40"><EventLog open onToggle={none} /></div>,
}
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div className="flex flex-col gap-6 p-4">{Object.entries(parts).map(([name, part]) => <div key={name} className="max-w-3xl"><div className="mb-1 text-xs text-ink-faint">{name}</div><div data-part={name}>{part}</div></div>)}</div></TooltipProvider>)
