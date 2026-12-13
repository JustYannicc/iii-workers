import { label } from "@ui-sdk/core/label"
import { createParts } from "./create-parts"

/**
 * Names a control. On a native <label> it names any control, by `for` or by
 * wrapping it. A control a <label> can't reach, like a radio group or a slider,
 * takes it as its name, and a press on the label activates it.
 * Its `view` gets the parts: `root`.
 * @experimental
 */
const Label = /* @__PURE__ */ createParts(label, {
  root: "label",
})

export type { LabelOptions, LabelPrimitive } from "@ui-sdk/core/label"

export { Label }
