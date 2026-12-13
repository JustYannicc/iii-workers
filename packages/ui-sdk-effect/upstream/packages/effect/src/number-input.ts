import { numberInput } from "@ui-sdk/core/number-input"
import { createConnected, createParts, type WithOptions } from "./create-parts"

// The numberInput with the control id a Field gives it, as the other adapters pass it.
const numberInField = numberInput as WithOptions<
  typeof numberInput,
  { controlId?: string }
>

/**
 * A number typed or stepped with buttons, keys, wheel or scrub. Its
 * `hiddenInput` part submits the number as is.
 * Its `view` gets the parts: `root`, `group`, `control`, `increment`, `decrement`, `scrubArea`, `scrubAreaCursor` and `hiddenInput`.
 * In a Field, pass `controlId: fieldControlId(field)` so the label names it.
 * @experimental
 */
const NumberInput = /* @__PURE__ */ createParts(numberInField, {
  root: "div",
  group: "div",
  control: "input",
  increment: "button",
  decrement: "button",
  "scrub-area": "div",
  "scrub-area-cursor": "div",
  "hidden-input": "input",
})

/**
 * A scrub area outside the number input, like an icon in a toolbar, and the
 * cursor inside it, connected through its `controller`. Until the number input mounts, it's a
 * plain element.
 * @experimental
 */
const ConnectedNumberInput = /* @__PURE__ */ createConnected(numberInput, {
  "scrub-area": {},
  "scrub-area-cursor": {},
})

export { createNumberInputController } from "@ui-sdk/core/number-input"
export type {
  NumberInputApi,
  NumberInputButtonProps,
  NumberInputButtonState,
  NumberInputChangeOptions,
  NumberInputController,
  NumberInputOptions,
  NumberInputPrimitive,
  NumberInputScrubAreaProps,
  NumberInputState,
  NumberInputValueChangeReason,
} from "@ui-sdk/core/number-input"

export { ConnectedNumberInput, NumberInput }
