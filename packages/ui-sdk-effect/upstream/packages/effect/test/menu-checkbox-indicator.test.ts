import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Menu, menuCheckable } from "../src/menu"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

const MenuWithChecks = Menu.with(menuCheckable)

const Message = UiSchema.TaggedEnum({ Toggled: {} })

const App = Html.component({
  name: "App",
  model: Schema.Boolean,
  message: Message,
}).make({
  init: () => true,
  update: ($) => !$.model,
  view: (h, on) =>
    h.div.children(
      h.button.class("toggle").on("click", () => Message.Toggled()),
      MenuWithChecks(h, {
        props: { defaultOpen: true },
        view: (menu) => {
          const indicator = {
            item: "checkbox-item" as const,
            itemKey: "minimap",
            keepMounted: true,
          }
          return contents(h).children(
            menu.present("content")
              ? menu
                  .content(h.div)
                  .children(
                    menu
                      .checkboxItem(h.div, { value: "minimap", checked: on })
                      .children(
                        "Minimap",
                        menu.present("item-indicator", indicator)
                          ? menu.itemIndicator(h.span, indicator).children("✓")
                          : null
                      )
                  )
              : null
          )
        },
      })
    ),
})

it("a controlled checkbox item's indicator follows its checked prop", () =>
  mounted(App, (app) =>
    Effect.gen(function* () {
      const indicator = () =>
        app.querySelector('[data-slot="menu-item-indicator"]')!
      expect(indicator().hasAttribute("data-checked")).toBe(true)
      app.querySelector<HTMLElement>(".toggle")!.click()
      yield* tick
      expect(indicator().hasAttribute("data-unchecked")).toBe(true)
      expect(indicator().hasAttribute("data-checked")).toBe(false)
    })
  ))
