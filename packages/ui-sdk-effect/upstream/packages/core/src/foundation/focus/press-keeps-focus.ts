// Presses that leave focus where it is, like on a list while typing goes on in
// its field, or on a token's remove button while the caret stays in the editor.
import { on } from "../kernel/events"

const fields =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

const touchPressWait = 1000

// Cancels a press on `el` so it takes no focus. A press on a field still
// focuses it, like a search field in a list or one a portal renders from inside
// it. A field around the part, like the editor a token's remove button sits in,
// doesn't count. Pointer and mouse events always target an element.
function holdFocus(event: Event, { el }: { el: HTMLElement | undefined }) {
  const field = (event.target as Element).closest(fields)
  if (field && !field.contains(el ?? null)) {
    return
  }
  event.preventDefault()
}

// Firefox moves focus on mousedown even when pointerdown was canceled.
const pressKeepsFocus = { pointerdown: holdFocus, mousedown: holdFocus }

// Some touch browsers, like iOS in-app webviews, still blur the field at the
// end of a tap `holdFocus` canceled, before the tap's click. Acting on that
// blur once the press ends lets the click land on what was pressed.
function createTouchPress() {
  let stop: (() => void) | undefined
  let held: (() => void) | undefined

  function cancel() {
    stop?.()
    stop = undefined
    held = undefined
  }

  function end() {
    const leave = held
    cancel()
    // After the click's own handlers, which a framework may run later in the
    // same dispatch.
    if (leave) {
      setTimeout(leave)
    }
  }

  return {
    start(event: PointerEvent) {
      if (event.pointerType !== "touch") {
        return
      }
      const doc = (event.target as Element).ownerDocument
      const offs = (["click", "pointercancel", "pointerdown"] as const).map(
        (type) => on(doc, type, end, { capture: true })
      )
      stop = () => offs.forEach((off) => off())
    },
    // Runs `leave` once the touch press in progress ends, and says whether one is.
    hold(leave: () => void) {
      if (!stop) {
        return false
      }
      held = leave
      const timer = setTimeout(end, touchPressWait)
      const unlisten = stop
      stop = () => {
        unlisten()
        clearTimeout(timer)
      }
      return true
    },
    cancel,
  }
}

type TouchPress = ReturnType<typeof createTouchPress>

export { createTouchPress, holdFocus, pressKeepsFocus, type TouchPress }
