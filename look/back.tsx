import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../src/components/shadcn/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../src/components/shadcn/dropdown-menu'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { BottomSheet, BottomSheetContent } from '../src/components/ui/BottomSheet'
import { ImageViewer } from '../src/components/ui/ImageViewer'
import { Select } from '../src/components/ui/Select'
import '../src/index.css'
const PIC = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="teal"/></svg>')
function Page() {
  const [sheet, setSheet] = useState(false)
  const [picture, setPicture] = useState(false)
  const [value, setValue] = useState('a')
  return (
    <TooltipProvider>
      <div className="flex flex-col gap-4 p-6">
        <Dialog>
          <DialogTrigger>Open dialog</DialogTrigger>
          <DialogContent>
            <DialogTitle>Rename the chat</DialogTitle>
            <DropdownMenu>
              <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
              <DropdownMenuContent><DropdownMenuItem>Archive</DropdownMenuItem></DropdownMenuContent>
            </DropdownMenu>
          </DialogContent>
        </Dialog>
        <button type="button" onClick={() => setPicture(true)}>Open picture</button>
        <ImageViewer open={picture} onOpenChange={setPicture} src={PIC} alt="A teal box" title="box.svg" />
        <button type="button" onClick={() => setSheet(true)}>Open sheet</button>
        <BottomSheet open={sheet} onOpenChange={setSheet}>
          <BottomSheetContent heading="Options">
            <Select aria-label="Pick one" value={value} onChange={setValue} options={[{ value: 'a', label: 'First' }, { value: 'b', label: 'Second' }]} />
          </BottomSheetContent>
        </BottomSheet>
      </div>
    </TooltipProvider>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(<Page />)
