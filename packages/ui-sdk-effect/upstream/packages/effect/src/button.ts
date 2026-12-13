import { button } from "@ui-sdk/core/button"
import { createParts } from "./create-parts"

/**
 * A button, or any element that acts as one: apply its `root` part to the
 * element.
 * Its `view` gets the parts: `root`.
 * @experimental
 */
const Button = /* @__PURE__ */ createParts(button, {
  root: "button",
})

export type {
  ButtonActionDetails,
  ButtonApi,
  ButtonOptions,
  ButtonPrimitive,
  ButtonState,
} from "@ui-sdk/core/button"

export { Button }
