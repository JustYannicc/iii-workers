// The focused option keeps the listbox's one tab stop when its value changes,
// as the listbox pattern returns focus to the option focused last.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Listbox } from "../src/listbox"
import { mounted, tick } from "./helpers"

Element.prototype.scrollIntoView ??= function () {}

// The middle option keeps its element, keyed by its place, as its value changes.
const Fruit = Html.component({
  name: "Fruit",
  model: Schema.String,
  message: Schema.TaggedUnion({ Renamed: {} }),
}).make({
  init: () => "b",
  update: () => "b2",
  view: (h, value) =>
    h.div(
      h.button
        .class("rename")
        .on("click", () => ({ _tag: "Renamed" as const }))
        .children("Rename"),
      Listbox(h, {
        view: (listbox) =>
          listbox
            .root(h.div)
            .attr("aria-label", "Fruit")
            .children(
              listbox.item(h.div.key("first"), { value: "a" }).children("A"),
              listbox.item(h.div.key("second"), { value }).children("B"),
              listbox.item(h.div.key("third"), { value: "c" }).children("C")
            ),
      })
    ),
})

it("the focused option keeps the tab stop and arrow keys when its value changes", () =>
  mounted(Fruit, (app) =>
    Effect.gen(function* () {
      const options = [...app.querySelectorAll<HTMLElement>('[role="option"]')]
      const press = (key: string) =>
        Effect.gen(function* () {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              bubbles: true,
              cancelable: true,
            })
          )
          yield* tick
        })
      options[0]!.focus()
      yield* press("ArrowDown")
      expect(document.activeElement).toBe(options[1])
      // The click doesn't move focus, as Solid's signal doesn't.
      app.querySelector<HTMLElement>(".rename")!.click()
      yield* tick
      expect(document.activeElement).toBe(options[1])
      expect(options.map((option) => option.tabIndex)).toEqual([-1, 0, -1])
      yield* press("ArrowDown")
      expect(document.activeElement).toBe(options[2])
    })
  ))
