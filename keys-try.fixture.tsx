import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { SharedTerminal, type SharedTerminalHandle } from '../src/components/ui/terminal/SharedTerminal'
import '../src/index.css'

const w = window as unknown as { sent: string[]; grid: number[]; term: SharedTerminalHandle }
w.sent = []
function Page() {
  const ref = useRef<SharedTerminalHandle>(null)
  useEffect(() => {
    const term = ref.current as SharedTerminalHandle
    w.term = term
    term.write('~/repo $ pnpm test\r\n 12 passed, 1 failed\r\n~/repo $ ')
    return term.onData((data) => w.sent.push(new TextDecoder().decode(data)))
  }, [])
  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: 12 }}>Terminal</div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <SharedTerminal ref={ref} fontSize={14} onResize={(cols, rows) => { w.grid = [cols, rows]; ref.current?.resize(cols, rows) }} />
      </div>
    </div>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(<Page />)
