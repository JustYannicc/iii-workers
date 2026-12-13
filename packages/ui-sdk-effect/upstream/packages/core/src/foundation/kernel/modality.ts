import { trusted } from "./trusted"

let modality: "keyboard" | "pointer" = "pointer"
let installed = false
// Whether `trackInput` has an install waiting on a microtask.
let scheduled = false
let restoring = false
let moving = false
// Whether the window lost focus since the last key or pointer press. The
// browser focuses the same element again when the user comes back, and that
// isn't keyboard use either.
let windowLeft = false
// The kind of the last pointer that pressed, for clicks that don't carry one.
// "virtual" is a press a screen reader made up.
let lastPointer: "mouse" | "touch" | "pen" | "virtual" = "mouse"
// A pointer press in the current task, which the touch event after it repeats.
let pointerPressed = false
const forgetPointerPress = () => (pointerPressed = false)
// Held weakly both ways, so an element focus left doesn't keep a removed tree alive.
const cameFrom = new WeakMap<Element, WeakRef<HTMLElement>>()
// Where Enter or Space was pressed in the current task. A button turns that
// key into a click with no pointer behind it.
let keyTarget: Node | null = null
const forgetKeyTarget = () => (keyTarget = null)

// Enter and Space on a button click it, Space on release, so both key events count.
function noteKey(event: KeyboardEvent) {
  if (event.key !== "Enter" && event.key !== " ") {
    return
  }
  keyTarget = event.target as Node
  setTimeout(forgetKeyTarget)
}

function noteKeydown(event: KeyboardEvent) {
  noteKey(event)
  windowLeft = false
  // Modifier keys alone, like Command held for a click, aren't keyboard use.
  // Tab always is, even with Option held, which Safari needs to reach buttons.
  const modifierOnly =
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    /^(Meta|Control|Alt|Shift)$/.test(event.key)
  if (event.key === "Tab" || !modifierOnly) {
    modality = "keyboard"
  }
}

// Some engines send a tap as touch events and a click, without pointer events,
// so a touchstart counts as a touch press too.
function notePress(event: PointerEvent | TouchEvent) {
  modality = "pointer"
  windowLeft = false
  if (!("pointerType" in event)) {
    if (!pointerPressed) {
      lastPointer = "touch"
    }
    return
  }
  pointerPressed = true
  setTimeout(forgetPointerPress)
  const type = event.pointerType
  lastPointer = isSyntheticPointer(event)
    ? "virtual"
    : type === "touch" || type === "pen"
      ? type
      : "mouse"
}

function noteFocus(event: FocusEvent) {
  const from = event.relatedTarget as HTMLElement | null
  if (from) {
    cameFrom.set(event.composedPath()[0] as Element, new WeakRef(from))
  }
}

// What had focus before it moved to `el` and on through what `inside` holds.
function focusedBefore(
  el: HTMLElement,
  inside: (node: HTMLElement) => boolean
) {
  const seen = new Set<Element>()
  let from: HTMLElement | undefined = el
  while (from && inside(from) && !seen.has(from)) {
    seen.add(from)
    from = cameFrom.get(from)?.deref()
  }
  return from && !inside(from) ? from : undefined
}

function install() {
  if (installed || typeof document === "undefined") {
    return
  }
  installed = true
  document.addEventListener("keydown", noteKeydown, true)
  document.addEventListener("keyup", noteKey, true)
  document.addEventListener("pointerdown", notePress, true)
  document.addEventListener("focusin", noteFocus, true)
  document.addEventListener("touchstart", notePress, {
    capture: true,
    passive: true,
  })
  window.addEventListener("blur", (event) => {
    if (event.target === window) {
      windowLeft = true
    }
  })
}

/**
 * Starts tracking input, so later changes can tell how they were caused. A
 * microtask later, before any key or pointer press can come, so a primitive
 * that calls it as it's made reads no `document` then, as on a server. Safe
 * to call often.
 */
function trackInput() {
  if (installed || scheduled) {
    return
  }
  scheduled = true
  queueMicrotask(install)
}

// A pointer with no size and no pressure is one assistive technology made up,
// like VoiceOver's double tap on iOS, rather than a finger or a mouse.
// TalkBack's double tap on Android comes as a one-pixel mouse with no pressure
// and no click count, which no real mouse sends: their pressure is 0.5.
function isSyntheticPointer(event: PointerEvent) {
  if (event.type === "pointermove") {
    return false
  }
  if (event.width === 0 && event.height === 0 && event.pressure === 0) {
    return true
  }
  return (
    event.pointerType === "mouse" &&
    event.width === 1 &&
    event.height === 1 &&
    event.pressure === 0 &&
    event.detail === 0
  )
}

// A click carries no pointer type every engine agrees on. One after a press
// takes the press's kind. One with no press behind it came from Enter or Space
// on the element, or else from something virtual.
function clickSource(event: MouseEvent) {
  if (event.detail > 0) {
    return lastPointer
  }
  const fromKey = !!keyTarget && keyTarget.contains(event.target as Node | null)
  return fromKey ? "keyboard" : "virtual"
}

// Shift+F10 and the context menu key fire `contextmenu` with no button, as a
// mouse event in Chromium. A Control-click on macOS fires it with the main button.
function isKeyboardContextMenu(event: Event) {
  const { pointerType } = event as PointerEvent
  return (
    event.type === "contextmenu" &&
    (event as MouseEvent).button !== 2 &&
    !(event as MouseEvent).ctrlKey &&
    pointerType !== "touch" &&
    pointerType !== "pen"
  )
}

// How the user is working now, by their last key or pointer press.
const currentSource = () => (modality === "keyboard" ? "keyboard" : lastPointer)

/**
 * How an event came about: a mouse, a finger, a pen or the keyboard. A click
 * with no pointer or key behind it is `"virtual"`, which may be assistive
 * technology. An event a script dispatched, like `el.click()`, is `"programmatic"`.
 * Without an event, how the user is working now, by their last key or pointer
 * press: `sourceOf() === "keyboard"` while they use the keyboard.
 * @stable
 */
function sourceOf(event?: Event) {
  install()
  if (!event) {
    return currentSource()
  }
  if (!trusted(event)) {
    return "programmatic"
  }
  if (event.type.startsWith("key") || isKeyboardContextMenu(event)) {
    return "keyboard"
  }
  if (event.type.startsWith("touch")) {
    return "touch"
  }
  if (event.type === "click") {
    return clickSource(event as MouseEvent)
  }
  const pointerType = (event as PointerEvent).pointerType
  if (
    pointerType === "mouse" ||
    pointerType === "touch" ||
    pointerType === "pen"
  ) {
    return isSyntheticPointer(event as PointerEvent) ? "virtual" : pointerType
  }
  // Other mouse events take the kind of the last press. A property check, not
  // `instanceof MouseEvent`, works without a DOM and for events from other frames.
  if ("button" in event) {
    return lastPointer
  }
  return currentSource()
}

/**
 * Whether the focus that just moved came from the keyboard, rather than a
 * pointer, a popup moving it in or back, or the window getting focus back.
 * @stable
 */
function isFocusFromKeyboard() {
  install()
  return modality === "keyboard" && !restoring && !moving && !windowLeft
}

// Moves focus back after a popup closed, marked as a restoration while it happens.
function restoreFocus(el: HTMLElement) {
  install()
  restoring = true
  try {
    el.focus({ preventScroll: true })
  } finally {
    restoring = false
  }
}

// Moves focus into a popup that's opening, marked so a tooltip on the element
// it lands on stays closed: the user opened the popup, not the tooltip.
function moveFocus(el: HTMLElement) {
  install()
  moving = true
  try {
    el.focus({ preventScroll: true })
  } finally {
    moving = false
  }
}

// The modality a popup starts in, from how it opened or an input source.
// Anything but a pointer, like a key or a screen reader's virtual click,
// counts as the keyboard.
const modalityOf = (opener: string) =>
  /^(pointer|touch|hover|mouse|pen)$/.test(opener)
    ? ("pointer" as const)
    : ("keyboard" as const)

// Virtual focus never matches :focus-visible, so data-modality is the hook.
// `keys`, like a combobox's input, is read at each press, so a trigger that
// took the popup over counts. A move counts past 2px.
function trackModality(
  el: HTMLElement,
  initial: "keyboard" | "pointer",
  keys?: () => (HTMLElement | undefined)[]
) {
  let current = initial
  let last: { x: number; y: number } | undefined
  const write = (next: "keyboard" | "pointer") => {
    current = next
    if (el.getAttribute("data-modality") !== next) {
      el.setAttribute("data-modality", next)
    }
  }
  write(initial)
  const onKey = (event: Event) => {
    const { metaKey, ctrlKey, key } = event as KeyboardEvent
    if (metaKey || ctrlKey || /^(Meta|Control|Alt|Shift)$/.test(key)) {
      return
    }
    const path = event.composedPath()
    if (
      path.includes(el) ||
      keys?.().some((own) => own && path.includes(own))
    ) {
      write("keyboard")
    }
  }
  // A screen reader's press stays keyboard use, as it started.
  const onDown = (event: PointerEvent) => {
    if (sourceOf(event) !== "virtual") {
      write("pointer")
    }
  }
  const onMove = (event: PointerEvent) => {
    const point = { x: event.clientX, y: event.clientY }
    const moved = last && Math.hypot(point.x - last.x, point.y - last.y) > 2
    last = point
    if (moved && current !== "pointer") {
      write("pointer")
    }
  }
  // A document listener sees a closed shadow root only as its host, so the
  // root the popup is in listens too.
  const roots = keys
    ? new Set<Node>([el.getRootNode(), el.ownerDocument])
    : [el]
  roots.forEach((root) => root.addEventListener("keydown", onKey, true))
  el.addEventListener("pointerdown", onDown, true)
  el.addEventListener("pointermove", onMove, true)
  return () => {
    roots.forEach((root) => root.removeEventListener("keydown", onKey, true))
    el.removeEventListener("pointerdown", onDown, true)
    el.removeEventListener("pointermove", onMove, true)
    el.removeAttribute("data-modality")
  }
}

// For a list that stays in the page, like Command's: only while focus is in
// it, starting from how the user works when focus comes in, like a Tab.
function trackInlineModality(el: HTMLElement) {
  install()
  let stop: (() => void) | undefined
  const end = () => {
    stop?.()
    stop = undefined
  }
  const start = () => {
    end()
    stop = trackModality(el, modalityOf(currentSource()))
  }
  const onFocusIn = (event: FocusEvent) => {
    if (!el.contains(event.relatedTarget as Node | null)) {
      start()
    }
  }
  const onFocusOut = (event: FocusEvent) => {
    if (!el.contains(event.relatedTarget as Node | null)) {
      end()
    }
  }
  if (el.contains((el.getRootNode() as Document | ShadowRoot).activeElement)) {
    start()
  }
  el.addEventListener("focusin", onFocusIn)
  el.addEventListener("focusout", onFocusOut)
  return () => {
    el.removeEventListener("focusin", onFocusIn)
    el.removeEventListener("focusout", onFocusOut)
    end()
  }
}

export {
  focusedBefore,
  isFocusFromKeyboard,
  modalityOf,
  moveFocus,
  restoreFocus,
  sourceOf,
  trackInlineModality,
  trackInput,
  trackModality,
}
