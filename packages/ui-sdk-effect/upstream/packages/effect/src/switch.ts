import { switchPrimitive } from "@ui-sdk/core/switch"
import { createParts } from "./create-parts"

/**
 * A control that turns a setting on or off. Its `input` part is the hidden
 * native input that takes part in the form.
 * Its `view` gets the parts: `root`, `input` and `thumb`.
 * @experimental
 */
const Switch = /* @__PURE__ */ createParts(switchPrimitive, {
  root: "button",
  input: "input",
  thumb: "span",
})

export { createSwitchController } from "@ui-sdk/core/switch"
export type {
  SwitchApi,
  SwitchCheckedChangeReason,
  SwitchController,
  SwitchOptions,
  SwitchPrimitive,
  SwitchState,
  SwitchThumbState,
} from "@ui-sdk/core/switch"

export { Switch }
