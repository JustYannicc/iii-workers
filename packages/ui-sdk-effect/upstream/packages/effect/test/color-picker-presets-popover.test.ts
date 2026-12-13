import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { beforeAll, expect, test } from "vitest"
import { ColorPicker } from "../src/color-picker"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

beforeAll(() => {
  HTMLElement.prototype.showPopover ??= function () {}
  HTMLElement.prototype.hidePopover ??= function () {}
  Element.prototype.checkVisibility = () => true
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    })
  )
})

const presets = ["#DC2626", "#EA580C", "#7C3AED", "#64748B"]

const picker = (value: string) =>
  Html.component({
    name: "Picker",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      ColorPicker(h, {
        props: { defaultValue: value },
        view: (color) =>
          color
            .root(h.div)
            .attr("aria-label", "Design color")
            .children(
              Popover(h, {
                view: (popover) =>
                  contents(h).children(
                    popover.trigger(h.button).children("Recolor"),
                    popover.present("content")
                      ? popover
                          .content(h.div)
                          .attr("aria-label", "Recolor")
                          .children(
                            color
                              .swatches(h.div)
                              .attr("aria-label", "Presets")
                              .children(
                                ...presets.map((preset) =>
                                  color.swatchItem(h.button.key(preset), {
                                    value: preset,
                                  })
                                )
                              )
                          )
                      : null
                  ),
              })
            ),
      }),
  })

// Opens the popover and returns what has focus, and the first preset.
const open = (value: string) =>
  mounted(picker(value), (app) =>
    Effect.gen(function* () {
      app.querySelector("button")!.click()
      yield* tick
      return {
        focused: document.activeElement as HTMLElement,
        first: document.querySelector("[role=option]"),
      }
    })
  )

test("a popover that opens on the presets focuses the selected one", async () => {
  const { focused } = await open("#7C3AED")
  expect(focused.getAttribute("role")).toBe("option")
  expect(focused.getAttribute("aria-selected")).toBe("true")
})

test("with no preset selected, it focuses the first", async () => {
  const { focused, first } = await open("#123456")
  expect(focused).toBe(first)
})
