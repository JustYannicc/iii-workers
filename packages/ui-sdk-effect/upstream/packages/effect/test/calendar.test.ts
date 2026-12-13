import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { afterEach, expect, test, vi } from "vitest"
import { Calendar } from "../src/calendar"
import { mounted, tick } from "./helpers"

afterEach(() => {
  vi.restoreAllMocks()
})

const Example = Html.component({
  name: "Example",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Calendar(h, {
      props: { locale: "en-US", defaultMonth: "2026-11" },
      view: (calendar) => {
        const props = { offset: 0, id: "0" }
        const state = calendar.stateOf("grid", props)
        return calendar.root(h.div).children(
          calendar.next(h.button).children("Next"),
          calendar.grid(h.table.key("0"), props).children(
            h.tbody.children(
              ...state.weeks.map((week, index) =>
                calendar
                  .week(h.tr.key(week[0]!.date), { id: `0-${index}` })
                  .children(
                    ...week.map((cell) => {
                      const day = { value: cell.date, offset: 0 }
                      return calendar
                        .day(h.td.key(cell.date), day)
                        .children(calendar.stateOf("day", day).label)
                    })
                  )
              )
            )
          )
        )
      },
    }),
})

test("a week the next month shows too keeps its own part", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  await mounted(Example, (app) =>
    Effect.gen(function* () {
      app.querySelector<HTMLElement>("[data-slot=calendar-next]")!.click()
      yield* tick
    })
  )
  expect(warn.mock.calls.flat().join("\n")).not.toContain("share the key")
})
