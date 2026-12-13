import { passwordInput } from "@ui-sdk/core/password-input"
import { createParts, type WithOptions } from "./create-parts"

// The passwordInput with the control id a Field gives it, as the other adapters pass it.
const passwordInField = passwordInput as WithOptions<
  typeof passwordInput,
  { controlId?: string }
>

/**
 * Holds the field and its toggle. Presses on its own text and icons focus the field.
 * Its `view` gets the parts: `root`, `control` and `toggle`.
 * In a Field, pass `controlId: fieldControlId(field)` so the label names it.
 * @experimental
 */
const PasswordInput = /* @__PURE__ */ createParts(
  passwordInField,
  {
    root: "div",
    control: "input",
    toggle: "button",
  },
  { textValue: ["control"] }
)

export { createPasswordInputController } from "@ui-sdk/core/password-input"
export type {
  InputValueChangeReason,
  PasswordInputController,
  PasswordInputOptions,
  PasswordInputPrimitive,
  PasswordInputState,
  PasswordInputVisibleChangeReason,
} from "@ui-sdk/core/password-input"

export { PasswordInput }
