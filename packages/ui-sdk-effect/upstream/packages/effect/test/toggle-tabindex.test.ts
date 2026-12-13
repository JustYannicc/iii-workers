import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Checkbox } from "../src/checkbox"
import { Switch } from "../src/switch"
import { mounted } from "./helpers"

// A checkbox and a switch on a native button keep the tabindex they're
// given, as in the other frameworks.
const Toggles = Html.component({
  name: "Toggles",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div.children(
      Checkbox(h, {
        view: (checkbox) =>
          checkbox
            .root(h.button)
            .attrs({ "aria-label": "Remember me", tabindex: "3" }),
      }),
      Switch(h, {
        view: (toggle) =>
          toggle
            .root(h.button)
            .attrs({ "aria-label": "Alerts", tabindex: "-1" }),
      })
    ),
})

const Span = Html.component({
  name: "Span",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Checkbox(h, {
      view: (checkbox) =>
        checkbox.root(h.span).attr("aria-label", "Remember me"),
    }),
})

test("a checkbox and a switch keep the tabindex they're given, like a button", () =>
  mounted(Toggles, (app) =>
    Effect.sync(() => {
      expect(
        app.querySelector('[role="checkbox"]')!.getAttribute("tabindex")
      ).toBe("3")
      expect(
        app.querySelector('[role="switch"]')!.getAttribute("tabindex")
      ).toBe("-1")
    })
  ))

test("a checkbox rendered as an element that takes no focus is still a tab stop", () =>
  mounted(Span, (app) =>
    Effect.sync(() => {
      expect(
        app.querySelector('[role="checkbox"]')!.getAttribute("tabindex")
      ).toBe("0")
    })
  ))
