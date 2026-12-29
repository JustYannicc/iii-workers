import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { Viewport } from 'ROOT/browser/ui/src/page/Viewport'
const w = window as any
w.sent = []
const c = document.createElement('canvas'); c.width = 390; c.height = 500
const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, 390, 500); x.fillStyle = '#222'; x.font = '20px sans-serif'; x.fillText('Sign in', 30, 60); x.strokeRect(30, 90, 320, 44)
const frame = { dataUrl: c.toDataURL(), width: 390, height: 500 } as any
function App() {
  const [ann, setAnn] = useState(false); w.annotate = setAnn
  return <><button id="before">before</button><div data-iii-ui="browser" style={{ display: 'flex', height: 500 }}>
    <Viewport frame={frame} loading={false} emptyLabel="" onClickAt={() => w.sent.push('click')} onScrollAt={() => {}}
      onTextInput={(t) => w.sent.push(t)} onPressKey={(k) => w.sent.push('<' + k + '>')} requestHint={async () => null}
      annotation={ann ? ({ annotations: [], selectedId: null } as any) : null} /></div></>
}
createRoot(document.getElementById('root')!).render(<App />)
