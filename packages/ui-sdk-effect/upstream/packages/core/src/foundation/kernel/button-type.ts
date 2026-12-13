/** Whether `type` is a button's: `button`, `submit` or `reset`. */
function isButtonType(type: unknown): type is "button" | "submit" | "reset" {
  return type === "button" || type === "submit" || type === "reset"
}

/**
 * Whether an element takes a button's `type`: a `<button>`, an `<input>`, or
 * a custom element, which may submit a form by default without one.
 */
function takesButtonType(localName: string) {
  return (
    localName === "button" || localName === "input" || localName.includes("-")
  )
}

export { isButtonType, takesButtonType }
