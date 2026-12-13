import { input, inputGroup } from "@ui-sdk/core/input"
import { controlAttrs, createParts } from "./create-parts"

/**
 * A text input.
 * Its `view` gets the parts: `root`.
 * @experimental
 */
const Input = /* @__PURE__ */ createParts(
  input,
  {
    root: "input",
  },
  { native: { root: controlAttrs }, textValue: ["root"] }
)

/**
 * Holds an Input or Textarea with icons, text and buttons around it. Presses
 * on its text and icons focus the field.
 * Its `view` gets the parts: `group` and `clear`.
 * @experimental
 */
const InputGroup = /* @__PURE__ */ createParts(
  inputGroup,
  {
    group: "div",
    clear: "button",
  },
  { name: "InputGroup" }
)

export { createInputController } from "@ui-sdk/core/input"
export type {
  InputController,
  InputGroupOptions,
  InputGroupPrimitive,
  InputGroupState,
  InputOptions,
  InputPrimitive,
  InputProps,
  InputState,
  InputValueChangeReason,
  TextareaOptions,
  TextareaPrimitive,
  TextareaProps,
  TextareaState,
  TextareaSubmitDetails,
} from "@ui-sdk/core/input"

export { Input, InputGroup }
