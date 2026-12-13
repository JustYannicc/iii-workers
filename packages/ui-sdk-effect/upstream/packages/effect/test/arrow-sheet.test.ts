// A sheet isn't placed against its trigger, so a view that renders the arrow
// while `present("arrow")` says so leaves it out of one.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

const app = (presentation: "sheet" | "popover") =>
  Html.component({ name: "App", model: Schema.Null }).make({
    init: () => null,
    view: (h) =>
      Popover(h, {
        props: { defaultOpen: true, presentation },
        view: (popover) => {
          const panel = popover
            .content(h.div)
            .children(
              popover.present("arrow") ? popover.arrow(h.div) : null,
              popover.title(h.h2).children("Share")
            )
          return contents(h).children(
            popover.trigger(h.button).children("Share"),
            popover.present("content")
              ? popover.present("viewport")
                ? popover.viewport(h.div).children(panel)
                : panel
              : null
          )
        },
      }),
  })

it.each([
  ["popover", 1],
  ["sheet", 0],
] as const)(
  "a popover shown as a %s renders %i arrows",
  (presentation, arrows) =>
    mounted(app(presentation), (page) =>
      Effect.gen(function* () {
        yield* tick
        expect(
          page.querySelector('[data-slot="popover-content"]')
        ).not.toBeNull()
        expect(
          page.querySelectorAll('[data-slot="popover-arrow"]')
        ).toHaveLength(arrows)
      })
    )
)
