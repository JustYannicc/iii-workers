// What Button and Toggle share: a part that acts like a button whatever it's
// rendered as. A native button keeps its own behavior, a link stays a link,
// and anything else becomes a button.
import { isField } from "../kernel/button-keys"

/** What a button-like part is rendered as, `unknown` until it binds. */
type ButtonElement = "button" | "link" | "other" | "unknown"

function buttonElement(el: HTMLElement) {
  if (el.tagName === "BUTTON") {
    return "button"
  }
  if (el.matches("a[href]")) {
    return "link"
  }
  return "other"
}

// The role a button-like part's slot declares: a native button or a link keeps its own.
function buttonRole<State>(
  elementOf: (state: State, context: { key: string }) => ButtonElement
) {
  return {
    role: (state: State, context: { key: string }) =>
      elementOf(state, context) === "other" ? ("button" as const) : undefined,
    roles: ["button"] as const,
  }
}

// A trigger rendered as something other than a native button or field, like a
// `<div>`, becomes a button with a tab stop, so the kernel presses it on Enter
// and Space. A link stays a link unless `links`, like a disclosure's, which toggles.
function bindButtonElement(el: HTMLElement, { links = false } = {}) {
  const element = buttonElement(el)
  if (element === "button" || isField(el) || (element === "link" && !links)) {
    return
  }
  if (!el.hasAttribute("role")) {
    el.setAttribute("role", "button")
  }
  // Browsers report 0 for every `<a>`, but one without an href can't take focus.
  if (
    element === "other" &&
    !el.hasAttribute("tabindex") &&
    (el.tabIndex < 0 || el.localName === "a")
  ) {
    el.setAttribute("tabindex", "0")
  }
}

// A native button is natively disabled, or keeps focus with aria-disabled when
// `focusable`. Links and other elements always use aria-disabled. Until a part
// binds, which is all a server sees, it gets both, and leaves its tab stop alone.
function buttonElementAttrs(
  element: ButtonElement,
  options: {
    type?: string
    disabled: boolean
    focusable: boolean
    tabindex?: string
  }
) {
  const native = element === "button"
  const unknown = element === "unknown"
  const mayBeNative = native || unknown
  const unfocusable = options.disabled && !options.focusable
  const leavesTabOrder = unfocusable && !mayBeNative
  const defaultTabindex = leavesTabOrder
    ? "-1"
    : element === "other"
      ? "0"
      : undefined
  return {
    // The kernel leaves it off once the part binds to an element that doesn't
    // take one (`takesButtonType`).
    type: options.type,
    disabled: mayBeNative && unfocusable ? "" : undefined,
    "aria-disabled":
      options.disabled && (unknown || !(native && unfocusable))
        ? "true"
        : undefined,
    tabindex: options.tabindex ?? defaultTabindex,
  }
}

// A press a link leaves to the browser: a new tab or window, or a download.
function opensElsewhere(event: Event | undefined, el: HTMLElement | undefined) {
  if (
    !event ||
    !el ||
    !(event instanceof MouseEvent) ||
    !el.matches("a[href]")
  ) {
    return false
  }
  const target = el.getAttribute("target")
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0 ||
    el.hasAttribute("download") ||
    (!!target && target !== "_self")
  )
}

export {
  bindButtonElement,
  buttonElement,
  buttonElementAttrs,
  type ButtonElement,
  buttonRole,
  opensElsewhere,
}
