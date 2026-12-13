import { meter } from "@ui-sdk/core/meter"
import { createParts } from "./create-parts"

/**
 * The root, which is the meter.
 * Its `view` gets the parts: `root`, `track`, `indicator`, `label` and `value`.
 * @experimental
 */
const Meter = /* @__PURE__ */ createParts(meter, {
  root: "div",
  track: "div",
  indicator: "div",
  label: "span",
  value: "span",
})

export type {
  MeterLabelDetails,
  MeterOptions,
  MeterPrimitive,
  MeterState,
  MeterValueState,
  NumberFormat,
} from "@ui-sdk/core/meter"

export { Meter }
