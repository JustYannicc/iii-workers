import { createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { FitAddon, Terminal, WebglAddon } from '../../../tmux/ui/xterm'
import { SharedTerminal, type SharedTerminalHandle } from '../src/components/ui/terminal/SharedTerminal'
import '@xterm/xterm/css/xterm.css'
import '../src/index.css'
/* One terminal the size of a pane, drawn by what tmux's page has today (its own
   settings, tmux/ui/src/page/use-terminal.ts) or by the console's shared one. */
const w = window as any
const kind = new URLSearchParams(location.search).get('kind')
w.__draw = new URLSearchParams(location.search).get('draw') ?? ''
const place = document.getElementById('root') as HTMLElement
place.style.cssText = 'width:1200px;height:760px'
const frame = () => new Promise((r) => requestAnimationFrame(r))
if (kind === 'shared') {
  const ref = createRef<SharedTerminalHandle>()
  createRoot(place).render(<SharedTerminal ref={ref} fontSize={14} onResize={(cols, rows) => { w.grid = [cols, rows]; w.ready = true }} />)
  w.write = async (data: Uint8Array) => ref.current?.write(data)
} else {
  const term = new Terminal({ cursorBlink: true, fontFamily: '"DejaVu Sans Mono", monospace', fontSize: 14, lineHeight: 1.15, scrollback: 2000, theme: { background: '#1a1b1e', foreground: '#e6e6e6' }, allowProposedApi: false })
  const fit = new FitAddon(); term.loadAddon(fit); term.open(place)
  if (kind === 'webgl') { const gl = new WebglAddon(); gl.onContextLoss(() => { w.lost = true }); term.loadAddon(gl) }
  fit.fit(); w.grid = [term.cols, term.rows]; w.ready = true
  w.write = (data: Uint8Array) => new Promise<void>((r) => term.write(data, r))
}
const enc = new TextEncoder()
/* What tmux sends: a pane of a coloured program painted anew, line by line. */
const paint = (n: number, cols: number, rows: number) => {
  let s = '\x1b[H'
  for (let y = 0; y < rows; y++) {
    s += `\x1b[${y + 1};1H`
    for (let x = 0; x < cols; x += 8) s += `\x1b[38;5;${(x + y + n) % 200 + 20}${x % 24 ? '' : ';1'}m${String((n * 7919 + x * 31 + y * 17) % 1e7).padStart(7, ' ')}\x1b[0m${x + 8 < cols ? ' ' : ''}`.replace(/$/, '')
  }
  return enc.encode(s)
}
const [cols, rows] = [120, 38]
w.repaint = async (count: number) => {
  const frames = Array.from({ length: 60 }, (_, i) => paint(i, cols, rows))
  const start = performance.now()
  for (let i = 0; i < count; i++) { await w.write(frames[i % 60]); await frame() }
  await frame()
  return performance.now() - start
}
/* A long log through the pane, in the pieces the worker sends. */
w.log = async (megabytes: number) => {
  let text = ''
  for (let i = 0; text.length < 16_000; i++) text += `\x1b[32m12:00:${String(i % 60).padStart(2, '0')}\x1b[0m worker[${i}] handled request ${i * 7919} in ${i % 97} ms, status=200 path=/api/v1/items/${i}\r\n`
  const piece = enc.encode(text)
  const start = performance.now()
  for (let sent = 0; sent < megabytes * 1e6; sent += piece.length) await w.write(piece)
  await frame(); await frame()
  return performance.now() - start
}
/* One key: how long until its echo is drawn. */
w.echo = async (count: number) => {
  const times: number[] = []
  for (let i = 0; i < count; i++) {
    await new Promise((r) => setTimeout(r, 25))
    const start = performance.now()
    await w.write(enc.encode('x')); await frame()
    const channel = new MessageChannel()
    await new Promise((r) => { channel.port1.onmessage = r; channel.port2.postMessage(0) })
    times.push(performance.now() - start)
  }
  return times.sort((a, b) => a - b)[Math.floor(count / 2)]
}
