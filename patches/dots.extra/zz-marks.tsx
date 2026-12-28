// @ts-nocheck: a page for measuring only, never part of a pull request.
import { createRoot } from 'react-dom/client'
import { DotMatrix } from './components/ui/DotMatrix'
import './index.css'
const q = new URLSearchParams(location.search), n = (k) => Number(q.get(k)) || 0
const css = {
  opacity: '@keyframes dm-comet{0%,8%{opacity:1}30%{opacity:.55}55%,100%{opacity:var(--dm-base)}}',
  steps: '.dot-matrix>i[data-on]{animation-timing-function:steps(4)!important}',
  textsteps: '.function-call-shimmer{animation-timing-function:steps(30)!important}',
  still: '*{animation:none!important}',
}[q.get('css')] ?? ''
if (q.get('dark')) document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')).render(
  <div style={{ width: 320, padding: 12 }}>
    <style>{css}</style>
    {Array.from({ length: n('dots') }, (_, i) => <div key={i} style={{ height: 26 }}><DotMatrix activity={['functions', 'thinking', 'preparing'][i % 3]} /> A chat at work {i}</div>)}
    {Array.from({ length: n('text') }, (_, i) => <div key={i} style={{ height: 26 }}><span className="function-call-shimmer">Reads the tests of the harness again</span></div>)}
  </div>,
)
