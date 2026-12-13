import { textarea } from "@ui-sdk/core/input"
import { controlAttrs, createParts } from "./create-parts"

/**
 * A multiline text input that can grow with its text.
 * Its `view` gets the parts: `root`.
 * @experimental
 */
const Textarea = /* @__PURE__ */ createParts(
  textarea,
  {
    root: "textarea",
  },
  // Enter submits only when the consumer handles it.
  { given: ["onSubmit"], native: { root: controlAttrs }, textValue: ["root"] }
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

export { Textarea }
