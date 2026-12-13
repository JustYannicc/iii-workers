import { isBrowser } from "./env"

/**
 * The top layer (the popover attribute) keeps popups above everything without
 * portals. Older browsers lack it, and adapters portal to the body instead.
 * @stable
 */
function supportsTopLayer() {
  return isBrowser && typeof HTMLElement.prototype.showPopover === "function"
}

// Told each container a popup renders into, as it renders: adapters resolve
// containers, inherited ones too, so core learns them only here. Held weakly,
// since a render that never mounts never stops watching.
const portalWatchers = new Set<
  WeakRef<(container: Element | DocumentFragment) => void>
>()

function watchPortals(watch: (container: Element | DocumentFragment) => void) {
  const ref = new WeakRef(watch)
  portalWatchers.add(ref)
  return () => {
    portalWatchers.delete(ref)
  }
}

/**
 * Where a popup should render. An explicit container wins. Without top layer
 * support, the body. Otherwise null: render in place.
 */
function portalTarget(container?: Element | DocumentFragment | null) {
  if (container) {
    for (const ref of portalWatchers) {
      const watch = ref.deref()
      if (watch) {
        watch(container)
      } else {
        portalWatchers.delete(ref)
      }
    }
    return container
  }
  if (isBrowser && !supportsTopLayer()) {
    return document.body
  }
  return null
}

const places = new WeakMap<Node, () => Node | null | undefined>()

/**
 * Notes where a node a popup moved into its container sits in the app: a
 * node left in its place, or one in the popup around it.
 */
function renderedAt(node: Node, place: () => Node | null | undefined) {
  places.set(node, place)
}

// Where a node a popup moved into its container sits in the app, if one did.
function placeOf(node: Node) {
  const place = places.get(node)?.()
  return place?.isConnected ? place : undefined
}

// Whether a node renders inside `outer` in the app, though a popup took it
// into a container: its own place, or one of a popup around it, is inside.
function rendersInside(outer: Node, node: Node | null | undefined) {
  let at = node
  while (at && !outer.contains(at)) {
    const place = places.get(at)?.()
    at = place?.isConnected ? place : (at.parentNode ?? (at as ShadowRoot).host)
  }
  return !!at
}

// The focused element, inside shadow roots too.
function activeElement(doc = document) {
  let active = doc.activeElement
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement
  }
  return active as HTMLElement | null
}

// The node, then each element it shows through in an outer tree: the slot
// it's assigned to and the host of its shadow root. An element in an outer
// tree holds the node when it holds one of these.
function composedHops(node: Node) {
  const hops = [node]
  let at: Node | null | undefined = node
  while (at) {
    const next: Node | null | undefined =
      (at as Element).assignedSlot ??
      at.parentNode ??
      (at as Partial<ShadowRoot>).host
    if (next && next !== at.parentNode) {
      hops.push(next)
    }
    at = next
  }
  return hops
}

// Whether `container` holds `node`, across shadow roots, like a button in the
// shadow root of a custom element inside a popup. `Node.contains` stops at them.
function composedContains(container: Node, node: Node) {
  return composedHops(node).some((hop) => container.contains(hop))
}

// The nearest element around `node` that matches `selector`, across shadow
// roots, like an item around a custom element's own label. `closest` stops at them.
function composedClosest<T extends Element>(node: Node, selector: string) {
  for (const hop of composedHops(node)) {
    const found = (hop as Element).closest?.<T>(selector)
    if (found) {
      return found
    }
  }
  return null
}

// Whether the user asked for less motion. Animations jump instead.
function prefersReducedMotion() {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

let platformOverride: "apple" | "other" | undefined

/**
 * Overrides platform detection for shortcuts and their labels, like in tests or on the server.
 * @stable
 */
function setPlatform(platform: "apple" | "other") {
  platformOverride = platform
}

let apple: boolean | undefined

function isApple() {
  if (platformOverride) {
    return platformOverride === "apple"
  }
  return (apple ??=
    isBrowser &&
    /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent))
}

// What to assume before the client is known. Servers render this, and the
// first client render matches it, so hydration never sees a mismatch.
function initialApple() {
  return platformOverride === "apple"
}

const keyNames: Record<string, string> = {
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  shift: "Shift",
  ctrl: "Control",
  control: "Control",
  cmd: "Meta",
  command: "Meta",
  meta: "Meta",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  enter: "Enter",
  return: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  space: "Space",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
}

function ariaKeys(shortcut: string, apple: boolean) {
  return shortcut
    .split("+")
    .map((key) => {
      const lower = key.toLowerCase()
      if (lower === "mod") {
        return apple ? "Meta" : "Control"
      }
      if (keyNames[lower]) {
        return keyNames[lower]
      }
      return key.length > 1
        ? key[0].toUpperCase() + key.slice(1)
        : key.toUpperCase()
    })
    .join("+")
}

/**
 * "mod+shift+n" becomes "Meta+Shift+N" on Apple platforms and "Control+Shift+N" elsewhere.
 * Several shortcuts for one action, like "mod+shift+z mod+y", stay apart by a space.
 * @stable
 */
function ariaKeyshortcuts(shortcut: string, apple = isApple()) {
  return eachShortcut(shortcut)
    .map((one) => ariaKeys(one, apple))
    .join(" ")
}

const appleGlyphs: Record<string, string> = {
  Meta: "⌘",
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Backspace: "⌫",
  Delete: "⌦",
  Enter: "↩",
  Escape: "⎋",
  Tab: "⇥",
  Space: "␣",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  PageUp: "⇞",
  PageDown: "⇟",
  Home: "↖",
  End: "↘",
}

// Apple writes modifiers as ⌃⌥⇧⌘, in that order, whatever order the shortcut lists them.
const appleModifiers = ["Control", "Alt", "Shift", "Meta"]
const appleRank = (key: string) => {
  const rank = appleModifiers.indexOf(key)
  return rank === -1 ? appleModifiers.length : rank
}

const names: Record<string, string> = {
  Control: "Ctrl",
  Delete: "Del",
  Escape: "Esc",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
}

/**
 * What to show next to an item: "⌘N" on Apple platforms, "Ctrl+N" elsewhere.
 * The text is wrapped in a left-to-right isolate, so a right-to-left layout
 * never reorders it into "N⌘". Of several shortcuts for one action, like
 * "mod+shift+z mod+y", it shows the first.
 * @stable
 */
function formatShortcut(shortcut: string, apple = isApple()) {
  const aria = ariaKeys(eachShortcut(shortcut)[0] ?? "", apple)
  if (!aria) {
    return ""
  }
  const keys = aria.split("+")
  const text = apple
    ? keys
        .sort((a, b) => appleRank(a) - appleRank(b))
        .map((key) => appleGlyphs[key] ?? key)
        .join("")
    : keys.map((key) => names[key] ?? key).join("+")
  return `\u2066${text}\u2069`
}

// Letters and digits match by physical key, through `event.code`, when the
// typed character isn't the key itself. Option+N on a Mac types "˜", and other
// alphabets type their own letters.
function matchesKey(event: KeyboardEvent, key: string) {
  const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key
  if (key === "Space") {
    return typed === " "
  }
  if (!/^[A-Z0-9]$/.test(key)) {
    return typed.toLowerCase() === key.toLowerCase()
  }
  if (typed === key.toLowerCase()) {
    return true
  }
  // A Latin letter or digit that isn't this key is another key on this layout.
  if (/^[a-z0-9]$/.test(typed)) {
    return false
  }
  return event.code === (/\d/.test(key) ? `Digit${key}` : `Key${key}`)
}

const punctuation: Record<string, [code: string, shifted: string]> = {
  ",": ["Comma", "<"],
  ".": ["Period", ">"],
  "/": ["Slash", "?"],
  ";": ["Semicolon", ":"],
  "'": ["Quote", '"'],
  "[": ["BracketLeft", "{"],
  "]": ["BracketRight", "}"],
  "-": ["Minus", "_"],
  "=": ["Equal", "+"],
  "`": ["Backquote", "~"],
  "\\": ["Backslash", "|"],
}

// Option+, on a Mac types "≤" and Shift+, types "<", so punctuation held with
// Option or Shift matches by physical key. Any other ASCII character there
// means the layout puts another key in that place.
function matchesPunctuation(event: KeyboardEvent, key: string) {
  const physical = punctuation[key]
  if (!physical || event.code !== physical[0]) {
    return false
  }
  return event.key === physical[1] || !/^[!-~]$/.test(event.key)
}

const parsed = [new Map<string, string[]>(), new Map<string, string[]>()]
const alternatives = new Map<string, string[]>()

function eachShortcut(shortcut: string) {
  return shortcut.split(/\s+/).filter(Boolean)
}

function matchesKeys(event: KeyboardEvent, shortcut: string, apple: boolean) {
  const cache = parsed[+apple]
  let keys = cache.get(shortcut)
  if (!keys) {
    cache.set(shortcut, (keys = ariaKeys(shortcut, apple).split("+")))
  }
  const key = keys.at(-1)!
  const shift = keys.includes("Shift")
  const alt = keys.includes("Alt")
  // A symbol's Shift is how the layout types it, like "?" on Shift+/ in US.
  const symbol =
    !shift &&
    key.length === 1 &&
    !/\d/.test(key) &&
    key.toLowerCase() === key.toUpperCase()
  const typed = matchesKey(event, key)
  return (
    (typed || ((shift || alt) && matchesPunctuation(event, key))) &&
    event.metaKey === keys.includes("Meta") &&
    event.ctrlKey === keys.includes("Control") &&
    event.altKey === alt &&
    ((typed && symbol) || event.shiftKey === shift)
  )
}

// Which of a shortcut's keys a press matches: "mod+y" of "mod+shift+z mod+y".
function matchedShortcut(
  event: KeyboardEvent,
  shortcut: string,
  apple = isApple()
) {
  // Chrome's autofill sends a keydown that isn't a KeyboardEvent, with no key.
  if (typeof event.key !== "string") {
    return undefined
  }
  let all = alternatives.get(shortcut)
  if (!all) {
    alternatives.set(shortcut, (all = eachShortcut(shortcut)))
  }
  return all.find((one) => matchesKeys(event, one, apple))
}

/**
 * Whether a key press matches a shortcut like `"mod+k"`. `mod` is Command on
 * Apple platforms and Control elsewhere, and letters match by physical key
 * when the layout types another character, like Option+N on a Mac, as does
 * punctuation held with Option or Shift, like Option+, on a Mac. A symbol
 * matches whether or not the layout needs Shift to type it, like `"?"`.
 * Several shortcuts with a space between, like `"mod+shift+z mod+y"`, match
 * when any does.
 * @experimental
 */
function matchesShortcut(
  event: KeyboardEvent,
  shortcut: string,
  apple = isApple()
) {
  return matchedShortcut(event, shortcut, apple) !== undefined
}

// Whether a shortcut holds Command, Control or Option, so it can't be typing.
function hasCommandModifier(keys: string) {
  return /(^|\+)(Meta|Control|Alt)(\+|$)/.test(ariaKeys(keys, true))
}

export {
  activeElement,
  ariaKeyshortcuts,
  composedClosest,
  composedContains,
  composedHops,
  formatShortcut,
  hasCommandModifier,
  initialApple,
  isApple,
  matchedShortcut,
  matchesShortcut,
  placeOf,
  portalTarget,
  prefersReducedMotion,
  renderedAt,
  rendersInside,
  setPlatform,
  supportsTopLayer,
  watchPortals,
}
