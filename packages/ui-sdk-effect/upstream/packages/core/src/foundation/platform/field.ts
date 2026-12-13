// What takes typing: a text field, a text area or editable content.

const keyboardless = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
])

// A field, the only thing a tap opens the on-screen keyboard for. A frame's
// field can't be seen from here, so a focused frame counts.
function isField(target: EventTarget | null) {
  let el = target as HTMLElement | null
  while (el?.shadowRoot?.activeElement) {
    el = el.shadowRoot.activeElement as HTMLElement
  }
  if (!el?.tagName) {
    return false
  }
  if (
    el.isContentEditable ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "IFRAME"
  ) {
    return true
  }
  return (
    el.tagName === "INPUT" && !keyboardless.has((el as HTMLInputElement).type)
  )
}

export { isField }
