import { radioGroup } from "@ui-sdk/core/radio"
import { createParts } from "./create-parts"

/**
 * Radios that share one value, with one tab stop and arrow keys between them.
 * Its `view` gets the parts: `group`, `root`, `input` and `indicator`.
 * @experimental
 */
const RadioGroup = /* @__PURE__ */ createParts(
  radioGroup,
  {
    group: "div",
    root: "div",
    input: "input",
    indicator: "span",
  },
  { name: "RadioGroup" }
)

export { createRadioGroupController } from "@ui-sdk/core/radio"
export type {
  RadioGroupApi,
  RadioGroupChangeOptions,
  RadioGroupController,
  RadioGroupOptions,
  RadioGroupPrimitive,
  RadioGroupState,
  RadioGroupValueChangeReason,
  RadioIndicatorProps,
  RadioIndicatorState,
  RadioProps,
  RadioState,
} from "@ui-sdk/core/radio"

export { RadioGroup }
