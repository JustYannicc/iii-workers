import { segmentedControl } from "@ui-sdk/core/segmented-control"
import { createParts } from "./create-parts"

/**
 * A row of options where exactly one is on, like a radio group drawn as
 * buttons, with an indicator that slides to the checked item.
 * Its `view` gets the parts: `root`, `item`, `input` and `indicator`.
 * @experimental
 */
const SegmentedControl = /* @__PURE__ */ createParts(segmentedControl, {
  root: "div",
  item: "div",
  input: "input",
  indicator: "span",
})

export { createSegmentedControlController } from "@ui-sdk/core/segmented-control"
export type {
  SegmentedControlApi,
  SegmentedControlChangeOptions,
  SegmentedControlController,
  SegmentedControlDirection,
  SegmentedControlIndicatorProps,
  SegmentedControlIndicatorState,
  SegmentedControlItemProps,
  SegmentedControlItemState,
  SegmentedControlOptions,
  SegmentedControlOrientation,
  SegmentedControlPrimitive,
  SegmentedControlState,
  SegmentedControlValueChangeReason,
} from "@ui-sdk/core/segmented-control"

export { SegmentedControl }
