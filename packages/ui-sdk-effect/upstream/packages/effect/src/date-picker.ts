import { datePicker } from "@ui-sdk/core/date-picker"
import { createParts } from "./create-parts"

/**
 * The root, and the hidden inputs that submit ISO dates. Without content it
 * renders an input, or two in range mode, the trigger and the popup.
 * Its `view` gets the parts: `root`, `input`, `hiddenInput`, `trigger`, `content`, `viewport`, `hint`, `clear`, `preset`, `heading`, `previous`, `next`, `monthSelect`, `yearSelect`, `grid`, `weekdays`, `weekday`, `week` and `day`.
 * @experimental
 */
const DatePicker = /* @__PURE__ */ createParts(
  datePicker,
  {
    root: "div",
    input: "input",
    "hidden-input": "input",
    trigger: "button",
    content: "div",
    viewport: "div",
    hint: "span",
    clear: "button",
    preset: "button",
    heading: "h2",
    previous: "button",
    next: "button",
    "month-select": "select",
    "year-select": "select",
    grid: "table",
    weekdays: "thead",
    weekday: "th",
    week: "tbody",
    day: "td",
  },
  // Each month's grid is its own part, keyed by its offset, and each preset by
  // its value, which may be a range.
  {
    keyBy: {
      grid: "offset",
      preset: (props) => JSON.stringify(props.value),
    },
    ownKey: ["viewport"],
  }
)

export { createDatePickerController } from "@ui-sdk/core/date-picker"
export type {
  CalendarDayState,
  CalendarGridCell,
  CalendarGridState,
  CalendarHeadingState,
  CalendarSelectOption,
  CalendarSelectState,
  CalendarStepState,
  CalendarWeekdayState,
  DateMatcher,
  DateMatchers,
  DatePickerApi,
  DatePickerChangeOptions,
  DatePickerClearState,
  DatePickerContentProps,
  DatePickerContentState,
  DatePickerController,
  DatePickerDismissReason,
  DatePickerHintState,
  DatePickerInputProps,
  DatePickerInputState,
  DatePickerMode,
  DatePickerMonthChangeReason,
  DatePickerOpenChangeReason,
  DatePickerOptions,
  DatePickerPresetProps,
  DatePickerPresetState,
  DatePickerPrimitive,
  DatePickerState,
  DatePickerTriggerState,
  DatePickerValue,
  DatePickerValueChangeReason,
  ISOMonth,
} from "@ui-sdk/core/date-picker"

export { DatePicker }
