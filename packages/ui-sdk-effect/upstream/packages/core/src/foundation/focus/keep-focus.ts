// Focus that follows an element a framework moves or renders anew.

import { activeElement, composedClosest } from "../platform/platform"

// Chrome moves focus off a disabled, inert or hidden element a frame later.
const focusLost = (active: Element) =>
  active === active.ownerDocument.body ||
  !active.isConnected ||
  active.matches(":disabled") ||
  composedClosest(active, "[inert]") !== null ||
  active.checkVisibility?.({ visibilityProperty: true }) === false

/**
 * Focuses the element `element()` returns if focus fell to the page, or
 * sits where it can't stay or on an ancestor of the element, a microtask and
 * a task from now. A focused element that a framework moves,
 * or renders as a new element in another place, loses focus: React puts it
 * back after its commit, plain DOM code doesn't, and other frameworks render
 * a microtask later, or a task later. Call it after a keyboard move.
 * @stable
 */
function keepFocus(element: () => HTMLElement | undefined) {
  const restore = () => {
    const el = element()
    const active = el && activeElement(el.ownerDocument)
    // Safari gives a clicked button's focus to its nearest focusable ancestor.
    if (
      el &&
      active !== el &&
      (!active || focusLost(active) || active.contains(el))
    ) {
      el.focus()
    }
  }
  queueMicrotask(restore)
  setTimeout(restore)
}

export { focusLost, keepFocus }
