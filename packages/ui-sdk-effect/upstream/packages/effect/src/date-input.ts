import { dateInput } from "@ui-sdk/core/date-input"
import { createParts } from "./create-parts"

/**
 * A date typed segment by segment, with the hidden input its ISO value submits
 * with. `stateOf("root").segments` lists the segments to render, each with the
 * `segment` part.
 * Its `view` gets the parts: `root`, `segment` and `hiddenInput`.
 * @experimental
 */
const DateInput = /* @__PURE__ */ createParts(dateInput, {
  root: "div",
  segment: "span",
  "hidden-input": "input",
})

export { createDateInputController } from "@ui-sdk/core/date-input"
export type {
  DateInputApi,
  DateInputChangeOptions,
  DateInputController,
  DateInputGranularity,
  DateInputOptions,
  DateInputPrimitive,
  DateInputSegmentData,
  DateInputSegmentProps,
  DateInputSegmentState,
  DateInputSegmentType,
  DateInputState,
  DateInputValueChangeReason,
  DateMatcher,
  DateMatchers,
  HourCycle,
} from "@ui-sdk/core/date-input"

export { DateInput }
