import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { contents } from "../src/primitive"
import {
  createTriggerMenuController,
  type ListHighlightDetails,
  TriggerMenu,
} from "../src/trigger-menu"
import { mounted, tick } from "./helpers"

const key = (target: HTMLElement, name: string) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })
  )

test("the Highlight event carries the item and its index, and an item's index places it in the whole list", () => {
  const controller = createTriggerMenuController()
  const highlighted: Array<{ value: unknown; index: number }> = []
  const triggers = [
    {
      char: "@",
      items: Array.from({ length: 50 }, (_, index) => ({
        value: `item-${index + 1}`,
        label: `Item ${index + 1}`,
      })),
    },
  ]
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      TriggerMenu(h, {
        props: { triggers, controller },
        onEmit: (event) => {
          if (event._tag === "Highlight") {
            const details: ListHighlightDetails = event.args[1]
            highlighted.push({ value: event.args[0], index: details.index })
          }
          return undefined
        },
        view: (menu) =>
          contents(h).children(
            menu.input(h.textarea.key("input")).attr("aria-label", "Message"),
            menu.present("content")
              ? menu.content(h.div.key("content")).children(
                  menu.list(h.div).children(
                    menu
                      .item(h.div.key("item-40").attr("id", "row"), {
                        value: "item-40",
                        label: "Item 40",
                        index: 39,
                      })
                      .children("Item 40")
                  )
                )
              : null
          ),
      }),
  })
  return mounted(App, (app) =>
    Effect.gen(function* () {
      const field = app.querySelector("textarea")!
      field.focus()
      void controller.open()
      yield* tick
      expect(highlighted.at(-1)).toEqual({ value: "item-1", index: 0 })
      key(field, "ArrowUp")
      yield* tick
      expect(highlighted.at(-1)).toEqual({ value: "item-50", index: 49 })
      const row = document.querySelector("#row")!
      expect(row.getAttribute("aria-posinset")).toBe("40")
      expect(row.getAttribute("aria-setsize")).toBe("50")
    })
  )
})
