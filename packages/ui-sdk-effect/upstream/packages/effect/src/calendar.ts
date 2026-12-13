import { calendar } from "@ui-sdk/core/calendar"
import { createParts } from "./create-parts"

/**
 * Months of days with one tab stop. Without content it renders Previous, the
 * heading and Next, and a grid for each month.
 * Its `view` gets the parts: `root`, `heading`, `previous`, `next`, `monthSelect`, `yearSelect`, `grid`, `weekdays`, `weekday`, `week` and `day`.
 * @experimental
 */
const Calendar = /* @__PURE__ */ createParts(
  calendar,
  {
    root: "div",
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
  // Each month's grid is its own part, keyed by its offset.
  { keyBy: { grid: "offset" } }
)

export { createCalendarController } from "@ui-sdk/core/calendar"
export type {
  CalendarAnchorChangeReason,
  CalendarApi,
  CalendarChangeOptions,
  CalendarController,
  CalendarDayProps,
  CalendarDayState,
  CalendarFocusedChangeReason,
  CalendarGridCell,
  CalendarGridProps,
  CalendarGridState,
  CalendarHeadingState,
  CalendarMode,
  CalendarMonthChangeReason,
  CalendarOptions,
  CalendarPrimitive,
  CalendarSelectOption,
  CalendarSelectState,
  CalendarState,
  CalendarStepState,
  CalendarValue,
  CalendarValueChangeReason,
  CalendarWeekdayProps,
  CalendarWeekdayState,
  DateMatcher,
  DateMatchers,
  ISOMonth,
} from "@ui-sdk/core/calendar"

export { Calendar }
