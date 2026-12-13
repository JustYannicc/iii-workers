import { progress } from "@ui-sdk/core/progress"
import { createParts } from "./create-parts"

/**
 * The root, which is the progressbar.
 * Its `view` gets the parts: `root`, `track`, `indicator`, `label` and `value`.
 * @experimental
 */
const Progress = /* @__PURE__ */ createParts(progress, {
  root: "div",
  track: "div",
  indicator: "div",
  label: "span",
  value: "span",
})

export type {
  GaugeLabelDetails,
  NumberFormat,
  ProgressOptions,
  ProgressPrimitive,
  ProgressState,
  ProgressStatus,
  ProgressValueState,
} from "@ui-sdk/core/progress"

export { Progress }
