import { checkbox, checkboxGroup } from "@ui-sdk/core/checkbox"
import { createParts } from "./create-parts"

/**
 * A control that's checked, unchecked or indeterminate. Its `input` part is the
 * hidden native input that takes part in the form.
 * Its `view` gets the parts: `root`, `input` and `indicator`.
 * @experimental
 */
const Checkbox = /* @__PURE__ */ createParts(checkbox, {
  root: "button",
  input: "input",
  indicator: "span",
})

/**
 * Checkboxes that share a name and a list of checked values. The group, not
 * each checkbox, sits in a field.
 * Its `view` gets the parts: `group` and `groupInput`.
 * @experimental
 */
const CheckboxGroup = /* @__PURE__ */ createParts(
  checkboxGroup,
  {
    group: "div",
    "group-input": "input",
  },
  { name: "CheckboxGroup" }
)

export {
  createCheckboxController,
  createCheckboxGroupController,
} from "@ui-sdk/core/checkbox"
export type {
  CheckboxApi,
  CheckboxChangeOptions,
  CheckboxCheckedChangeReason,
  CheckboxController,
  CheckboxGroupApi,
  CheckboxGroupChangeOptions,
  CheckboxGroupController,
  CheckboxGroupOptions,
  CheckboxGroupPrimitive,
  CheckboxGroupState,
  CheckboxGroupValueChangeReason,
  CheckboxIndicatorProps,
  CheckboxIndicatorState,
  CheckboxOptions,
  CheckboxPrimitive,
  CheckboxState,
  CheckedState,
} from "@ui-sdk/core/checkbox"

export { Checkbox, CheckboxGroup }
