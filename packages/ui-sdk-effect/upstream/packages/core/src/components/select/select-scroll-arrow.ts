import type {
  BaseSlotProps,
  SlotDefinition,
} from "../../foundation/kernel/primitive-types"
import type { SelectApi, SelectState } from "./select-api"

// Pixels a hovered arrow scrolls per millisecond.
const speed = 0.5

function bindScrollArrow(el: HTMLElement, by: -1 | 1, scroller: HTMLElement) {
  const win = el.ownerDocument.defaultView!
  let frame = 0
  let last = 0
  const stop = () => {
    win.cancelAnimationFrame(frame)
    frame = 0
  }
  const update = () => {
    const room =
      by < 0
        ? scroller.scrollTop
        : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
    const hidden = room < 1
    // Arrows inside the scroller would hear their own write and loop.
    if (el.hidden !== hidden) {
      el.hidden = hidden
    }
    if (hidden) {
      stop()
    }
  }
  const step = (time: number) => {
    scroller.scrollTop += by * speed * (last ? time - last : 16)
    last = time
    frame = win.requestAnimationFrame(step)
  }
  const start = (event: PointerEvent) => {
    if (event.pointerType !== "touch" && !frame) {
      last = 0
      frame = win.requestAnimationFrame(step)
    }
  }
  update()
  const resized =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(update)
  resized?.observe(scroller)
  const changed = new MutationObserver(update)
  changed.observe(scroller, {
    childList: true,
    subtree: true,
    attributeFilter: ["hidden"],
  })
  scroller.addEventListener("scroll", update, { passive: true })
  el.addEventListener("pointerenter", start)
  el.addEventListener("pointerleave", stop)
  return () => {
    stop()
    resized?.disconnect()
    changed.disconnect()
    scroller.removeEventListener("scroll", update)
    el.removeEventListener("pointerenter", start)
    el.removeEventListener("pointerleave", stop)
  }
}

// Hidden while the list can't scroll its way, so it shows only for long lists.
function scrollArrowPart(by: -1 | 1) {
  return {
    attrs: () => ({ "aria-hidden": "true" }),
    // The list may bind after an arrow placed before it.
    bind(el, { api }) {
      let stop: (() => void) | undefined
      let bound = true
      queueMicrotask(() => {
        const scroller = api.internal.scrollElement()
        if (bound && scroller) {
          stop = bindScrollArrow(el, by, scroller)
        }
      })
      return () => {
        bound = false
        stop?.()
      }
    },
  } satisfies SlotDefinition<SelectState, SelectApi, BaseSlotProps>
}

export { scrollArrowPart }
