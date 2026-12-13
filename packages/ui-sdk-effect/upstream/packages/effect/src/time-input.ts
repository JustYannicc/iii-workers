import { timeInput } from "@ui-sdk/core/time-input"
import { createParts } from "./create-parts"

/**
 * A time typed segment by segment, with the hidden input the time submits with.
 * `stateOf("root").segments` lists the segments to render, each with the
 * `segment` part.
 * Its `view` gets the parts: `root`, `segment` and `hiddenInput`.
 * @experimental
 */
const TimeInput = /* @__PURE__ */ createParts(timeInput, {
  root: "div",
  segment: "span",
  "hidden-input": "input",
})

export { createTimeInputController } from "@ui-sdk/core/time-input"
export type {
  HourCycle,
  TimeInputApi,
  TimeInputChangeOptions,
  TimeInputController,
  TimeInputGranularity,
  TimeInputOptions,
  TimeInputPrimitive,
  TimeInputSegmentData,
  TimeInputSegmentProps,
  TimeInputSegmentState,
  TimeInputSegmentType,
  TimeInputState,
  TimeInputValueChangeReason,
} from "@ui-sdk/core/time-input"

export { TimeInput }
