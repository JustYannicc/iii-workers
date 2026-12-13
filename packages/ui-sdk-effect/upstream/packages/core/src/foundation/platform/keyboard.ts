// The on-screen keyboard, measured from the visual viewport. iOS and Android
// browsers shrink only the visual viewport when the keyboard opens, so a
// centered dialog or a sheet would sit under it.
import { isField } from "./field"

// The keyboard's height in CSS pixels: how much less of the screen the page
// gets while a field has focus than before it. Compared on screen, so zoom, or
// a layout viewport that shrinks along with the keyboard, doesn't hide it.
function keyboardHeight(view: Window) {
  let before = { width: 0, height: 0 }
  // Without a touch screen there's no on-screen keyboard, and a window made
  // shorter only looks like one.
  const touch = view.matchMedia?.("(any-pointer: coarse)")
  const fine = view.matchMedia?.("(pointer: fine)")
  let outer = view.outerHeight
  return (size: ViewportSize, event?: Event) => {
    const now = {
      width: size.width * size.scale,
      height: size.height * size.scale,
    }
    // A touch laptop's window resized is the page without a keyboard, but a
    // phone's can shrink with its keyboard. A turn is measured below.
    if (view.outerHeight !== outer) {
      outer = view.outerHeight
      if (fine?.matches && Math.abs(now.width - before.width) <= 1) {
        before = now
      }
    }
    // Focus going from one field to the next keeps the keyboard open.
    const moving =
      event?.type === "focusout" && isField((event as FocusEvent).relatedTarget)
    if (touch && !touch.matches) {
      return 0
    }
    if (!isField(view.document.activeElement) && !moving) {
      // Focus leaves before the keyboard closes, so only a resize or a scroll measures the page without it.
      if (!event?.type.startsWith("focus")) {
        before = now
      }
      return 0
    }
    // Turned while typing, or opened with the keyboard up: the layout viewport is the page without it.
    if (Math.abs(now.width - before.width) > 1) {
      before = { width: now.width, height: size.layoutHeight * size.scale }
    }
    return Math.max(0, Math.round((before.height - now.height) / size.scale))
  }
}

const pageZoom = new WeakMap<Window, number>()

// Whether the on-screen keyboard is open: it covers part of the layout
// viewport, or a field has it open, like after iOS pans the page.
function isKeyboardOpen(view: Window, size: ViewportSize, keyboard: number) {
  return keyboard > 0 || keyboardInset(view, size, 0) > 0
}

// How much of the layout viewport's bottom the keyboard covers: what lies
// below what's on screen, up to a measured keyboard. Unmeasured, a pinch-zoomed
// page covers none, while Safari's own page zoom, its scale at full height, does.
function keyboardInset(view: Window, size: ViewportSize, keyboard: number) {
  const covered = Math.max(0, size.layoutHeight - size.offsetTop - size.height)
  if (Math.abs(size.height - size.layoutHeight) <= 1) {
    pageZoom.set(view, size.scale)
  }
  if (keyboard > 0) {
    return Math.round(Math.min(keyboard, covered))
  }
  return size.scale > (pageZoom.get(view) ?? 1) + 0.01 ? 0 : Math.round(covered)
}

// Writes --keyboard-inset, --visual-viewport-* and, while the keyboard is open,
// data-keyboard on `el` until the cleanup. `onChange` hears an inset change:
// `before` runs first, so it can read the layout it replaces.
function trackKeyboard(
  el: HTMLElement,
  onChange?: { before: () => void; after: () => void }
) {
  const view = el.ownerDocument.defaultView
  const viewport = view?.visualViewport
  if (!view || !viewport) {
    return () => {}
  }
  let current: number | null = null
  // A Toast region is always bound, and every focus change measures.
  const write = (name: string, px: number) => {
    const value = `${px}px`
    if (el.style.getPropertyValue(name) !== value) {
      el.style.setProperty(name, value)
    }
  }
  // `--keyboard-inset` stays the covered part alone, as components have always read it.
  const apply = (size: ViewportSize, height: number) => {
    const inset = keyboardInset(view, size, 0)
    const changed = current !== null && inset !== current
    current = inset
    if (changed) {
      onChange?.before()
    }
    write("--keyboard-inset", inset)
    write("--visual-viewport-width", Math.round(size.width))
    write("--visual-viewport-height", Math.round(size.height))
    write("--visual-viewport-top", Math.round(size.offsetTop))
    el.toggleAttribute("data-keyboard", isKeyboardOpen(view, size, height))
    if (changed) {
      onChange?.after()
    }
  }
  // Read after a controlled open rendered, content still in the page's flow
  // can widen a phone's layout viewport and look like a keyboard.
  const measured = early.get(view)
  const stop = followKeyboard(
    view,
    apply,
    measured &&
      measured.layoutHeight - measured.offsetTop - measured.height <= 1
      ? measured
      : measureViewport(view, viewport)
  )
  return () => {
    stop()
    for (const name of [
      "--keyboard-inset",
      "--visual-viewport-width",
      "--visual-viewport-height",
      "--visual-viewport-top",
    ]) {
      el.style.removeProperty(name)
    }
    el.removeAttribute("data-keyboard")
  }
}

type ViewportSize = {
  width: number
  layoutHeight: number
  height: number
  offsetTop: number
  scale: number
}

function measureViewport(view: Window, viewport: VisualViewport) {
  return {
    width: viewport.width,
    layoutHeight: view.innerHeight,
    height: viewport.height,
    offsetTop: viewport.offsetTop,
    scale: viewport.scale,
  }
}

// The visual viewport, or the window where a browser has none.
function sizeOf(view: Window) {
  const visual = view.visualViewport
  if (visual) {
    return measureViewport(view, visual)
  }
  return {
    width: view.innerWidth,
    layoutHeight: view.innerHeight,
    height: view.innerHeight,
    offsetTop: 0,
    scale: 1,
  }
}

type KeyboardFollower = (
  size: ViewportSize,
  keyboard: number,
  event?: Event
) => void

const keyboardByView = new WeakMap<
  Window,
  { followers: Set<KeyboardFollower>; height: number; stop: () => void }
>()

// Made apart from any follower, like `shareViewport`, so it never keeps one alive.
function shareKeyboard(view: Window, size: ViewportSize) {
  const followers = new Set<KeyboardFollower>()
  const keyboard = keyboardHeight(view)
  const shared = { followers, height: 0, stop: () => {} }
  const notify = (size: ViewportSize, event: Event) => {
    const height = keyboard(size, event)
    shared.height = height
    for (const follow of followers) {
      follow(size, height, event)
    }
  }
  const measure = (event: Event) => notify(sizeOf(view), event)
  const visual = view.visualViewport
  const stopViewport = visual ? followViewport(view, visual, notify) : () => {}
  view.addEventListener("resize", measure)
  view.document.addEventListener("focusin", measure)
  view.document.addEventListener("focusout", measure)
  shared.stop = () => {
    stopViewport()
    view.removeEventListener("resize", measure)
    view.document.removeEventListener("focusin", measure)
    view.document.removeEventListener("focusout", measure)
    keyboardByView.delete(view)
  }
  shared.height = keyboard(size)
  keyboardByView.set(view, shared)
  return shared
}

// Every bindViewport, bindAvoidKeyboard and trackKeyboard on a window shares
// one set of listeners, which measure the viewport and the keyboard once per event.
function followKeyboard(
  view: Window,
  follower: KeyboardFollower,
  size = sizeOf(view)
) {
  const shared = keyboardByView.get(view) ?? shareKeyboard(view, size)
  const { followers, stop } = shared
  followers.add(follower)
  // A follower joining later hears the keyboard as it stands, without measuring
  // anew: between one field's blur and the next one's focus that would read the
  // page under an open keyboard as the page without one.
  follower(size, shared.height)
  return () => {
    if (followers.delete(follower) && !followers.size) {
      stop()
    }
  }
}

type ViewportFollower = (size: ViewportSize, event: Event) => void

const followersByViewport = new WeakMap<
  VisualViewport,
  { followers: Set<ViewportFollower>; stop: () => void }
>()

// Made in a function of its own: closures made in one call share its scope,
// so a `stop` made beside a follower would keep that follower and its element.
function shareViewport(view: Window, viewport: VisualViewport) {
  const followers = new Set<ViewportFollower>()
  const measure = (event: Event) => {
    const size = measureViewport(view, viewport)
    for (const follow of followers) {
      follow(size, event)
    }
  }
  viewport.addEventListener("resize", measure)
  viewport.addEventListener("scroll", measure)
  const stop = () => {
    viewport.removeEventListener("resize", measure)
    viewport.removeEventListener("scroll", measure)
    followersByViewport.delete(viewport)
  }
  const shared = { followers, stop }
  followersByViewport.set(viewport, shared)
  return shared
}

// A toast region, a dialog and a sheet follow the same visual viewport, so they
// share its listeners and one measurement per event instead of one each.
function followViewport(
  view: Window,
  viewport: VisualViewport,
  follower: ViewportFollower
) {
  const { followers, stop } =
    followersByViewport.get(viewport) ?? shareViewport(view, viewport)
  followers.add(follower)
  return () => {
    if (followers.delete(follower) && !followers.size) {
      stop()
    }
  }
}

const early = new WeakMap<Window, ViewportSize>()

/**
 * Measures the viewport for `trackKeyboard` later in the same task. Like
 * `measureScrollerEarly`: a dialog calls it as it starts to open, while
 * reading layout is free, instead of after it rendered and locked the page.
 */
function measureViewportEarly(view: Window | null | undefined) {
  const viewport = view?.visualViewport
  if (!view || !viewport || early.has(view)) {
    return
  }
  early.set(view, measureViewport(view, viewport))
  setTimeout(() => early.delete(view))
}

export {
  followKeyboard,
  isKeyboardOpen,
  keyboardInset,
  measureViewportEarly,
  trackKeyboard,
  type ViewportSize,
}
