import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Calendar, type CalendarOptions } from "../src/calendar"
import type { PartsOf } from "../src/primitive"
import { renderToString } from "./helpers"

type H = Html.H<never>

// A month's table, as the docs write it, with a class and content for its
// weekdays and days.
function grid(h: H, calendar: PartsOf<typeof Calendar>, offset: number) {
  const id = String(offset)
  const state = calendar.stateOf("grid", { offset, id })
  return calendar.grid(h.table.key(id), { offset, id }).children(
    h.thead.children(
      calendar.weekdays(h.tr, { id }).children(
        ...state.weekdays.map((_, index) => {
          const weekday = { index, id: `${offset}-${index}` }
          return calendar
            .weekday(h.th.key(String(index)), weekday)
            .class("weekday")
            .children(calendar.stateOf("weekday", weekday).label)
        })
      )
    ),
    h.tbody.children(
      ...state.weeks.map((week, index) =>
        calendar
          .week(h.tr.key(week[0]!.date), { id: `${offset}-${index}` })
          .children(
            ...week.map((cell) => {
              if (cell.hidden) {
                return h.td.key(cell.date)
              }
              const day = { value: cell.date, offset }
              return calendar
                .day(h.td.key(cell.date), day)
                .class("day")
                .children(`day ${calendar.stateOf("day", day).label}`)
            })
          )
      )
    )
  )
}

const page = (props: CalendarOptions) =>
  Html.component({
    name: "Page",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Calendar(h, {
        props,
        view: (calendar) =>
          calendar
            .root(h.div)
            .children(
              calendar.previous(h.button).children("‹"),
              calendar
                .heading(h.h2)
                .children(calendar.stateOf("heading").label),
              calendar.next(h.button).children("›"),
              ...Array.from({ length: props.months ?? 1 }, (_, offset) =>
                grid(h, calendar, offset)
              )
            ),
      }),
  })

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a calendar", () => {
  test("renders the month with one tab stop on the selection, and no today", async () => {
    const html = await renderToString(page({ defaultValue: "2026-10-16" }))
    expect(typeof window).toBe("undefined")
    expect(html).toContain('role="grid"')
    expect(html).toContain("October 2026")
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html).toMatch(/tabindex="0"[^>]*data-value="2026-10-16"/)
    expect(html).not.toContain('aria-current="date"')
  })

  test("two months render two grids under one heading", async () => {
    const html = await renderToString(
      page({ months: 2, defaultMonth: "2026-10" })
    )
    expect(html.match(/role="grid"/g)).toHaveLength(2)
    expect(html).toMatch(/October\s–\sNovember 2026/)
  })

  test("weekdays and weeks render each header and day from the grid's state", async () => {
    const html = await renderToString(
      page({ defaultMonth: "2026-10", showOutsideDays: false })
    )
    expect(html.match(/class="weekday"/g)).toHaveLength(7)
    expect(html.match(/class="day"/g)).toHaveLength(31)
    expect(html).toContain(">day 31<")
    // October 2026 starts on a Thursday, so four empty cells come first.
    expect(html.match(/<td><\/td>/g)).toHaveLength(4)
  })
})
