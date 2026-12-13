import { css } from "../../foundation/kernel/inline-style"

// What keeps the input invisible over the slots in every state. layer.css
// carries it too, for markup a strict policy strips of its inline style.
const inputBase = {
  position: "absolute",
  inset: 0,
  height: "100%",
  margin: 0,
  padding: 0,
  border: 0,
  outline: "none",
  "box-shadow": "none",
  appearance: "none",
  background: "transparent",
  color: "transparent",
  "-webkit-text-fill-color": "transparent",
  "caret-color": "transparent",
  "font-size": "16px",
  "font-family": "monospace",
  "letter-spacing": "-0.5em",
}
// The root holds the input, so it can't reach past the component for presses.
const rootStyle = "position:relative"
const otpInputRule = `@layer ui-sdk{:where([data-slot="otp-input"]){${rootStyle}}:where([data-slot="otp-input-control"]){${css({ ...inputBase, width: "100%" })}}}`

export { inputBase, otpInputRule, rootStyle }
