import { createRoot } from 'react-dom/client'
import { navRowVariants } from '../src/components/ui/nav-row'
import { cn } from '../src/lib/utils'
import '../src/index.css'
const wash = 'bg-sidebar-accent/60 text-sidebar-accent-foreground'
const Rows = () => (
  <>
    <div id="chosen" data-active className={cn(navRowVariants())}>Chosen</div>
    <div id="both" data-active aria-selected className={cn(navRowVariants())}>Chosen, arrow keys (Settings)</div>
    <div id="both-workers" data-active aria-selected className={cn(navRowVariants({ size: 'auto' }), wash)}>Chosen, arrow keys (Workers)</div>
    <div id="arrow" aria-selected className={cn(navRowVariants(), wash)}>Arrow keys</div>
    <div id="other" aria-selected={false} className={cn(navRowVariants())}>Another</div>
  </>
)
createRoot(document.getElementById('root') as HTMLElement).render(<div style={{ width: 300, padding: 20, display: 'grid', gap: 4 }}><Rows /></div>)
