import { createRoot } from 'react-dom/client'
import { navRowVariants } from '../src/components/ui/nav-row'
import { cn } from '../src/lib/utils'
import '../src/index.css'
const MATCH = 'bg-transparent font-medium text-foreground group-data-active/row:ink-selected-foreground'
const row = cn(navRowVariants({ size: 'auto' }), 'gap-2.5 py-2 ink-row-ink')
createRoot(document.getElementById('root') as HTMLElement).render(
  <div>
    <div data-active className={cn(navRowVariants())}><mark id="chosen">a</mark><mark id="chosen-match" className={MATCH}>b</mark></div>
    <div className={cn(navRowVariants())}><mark id="other-match" className={MATCH}>c</mark></div>
    <div id="engine" className={row}>d</div>
    <div id="engine-chosen" data-active className={row}>e</div>
  </div>,
)
