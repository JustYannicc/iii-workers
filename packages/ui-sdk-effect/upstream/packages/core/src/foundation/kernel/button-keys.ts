// Enter presses a button as it goes down and Space as it comes up, as a native
// button does, for a part rendered as anything else. Space never scrolls the
// page. A button or a field handles its own keys, and a link follows on Enter.
import { withSource } from "./details"
import { trusted } from "./trusted"

const isField = (el: Element) =>
  ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) ||
  !!(el as HTMLElement).isContentEditable

const pressesItself = (el: Element, key: string) =>
  el.tagName === "BUTTON" ||
  isField(el) ||
  (el.matches("a[href]") &&
    (key === "Enter" || el.getAttribute("role") !== "button"))

// The click a key makes reports the person's key, as a native button's own
// click does, since a script's click reports itself as programmatic. A key an
// agent sends isn't a person's, so its click keeps the agent's source.
function keyClick(event: KeyboardEvent, el: Element) {
  // An SVG element has no `click()`, so it gets the click a script would dispatch.
  const click = () =>
    typeof (el as HTMLElement).click === "function"
      ? (el as HTMLElement).click()
      : el.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true })
        )
  if (trusted(event)) {
    withSource("keyboard", click)
  } else {
    click()
  }
}

function buttonKeydown(event: KeyboardEvent, el: Element) {
  if (event.target !== el || pressesItself(el, event.key)) {
    return
  }
  if (event.key === "Enter") {
    event.preventDefault()
    if (!event.repeat) {
      keyClick(event, el)
    }
  } else if (event.key === " ") {
    event.preventDefault()
  }
}

function buttonKeyup(event: KeyboardEvent, el: Element) {
  if (event.target === el && event.key === " " && !pressesItself(el, " ")) {
    keyClick(event, el)
  }
}

export { buttonKeydown, buttonKeyup, isField }
