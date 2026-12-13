import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Menu, menuCheckable } from "../src/menu"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

const MenuWithChecks = Menu.with(menuCheckable)

const Message = UiSchema.TaggedEnum({ SetOpen: { open: Schema.Boolean } })

// Effect UI has no generated names: the view names the group, the same name
// each time the content mounts.
const App = Html.component({
  name: "App",
  model: Schema.Boolean,
  message: Message,
}).make({
  init: () => true,
  update: ($, message) => message.open,
  view: (h, open) =>
    h.div.children(
      h.button.class("open").on("click", () => Message.SetOpen({ open: true })),
      h.button
        .class("close")
        .on("click", () => Message.SetOpen({ open: false })),
      MenuWithChecks(h, {
        props: { open },
        onEmit: (event) =>
          event._tag === "OpenChange"
            ? Message.SetOpen({ open: event.args[0] })
            : undefined,
        view: (menu) =>
          contents(h).children(
            menu.present("content")
              ? menu.content(h.div).children(
                  menu
                    .radioGroup(h.div, {
                      id: "theme",
                      name: "theme",
                      defaultValue: "light",
                    })
                    .children(
                      ...["light", "dark"].map((value) =>
                        menu
                          .radioItem(h.div.key(value), {
                            value,
                            group: "theme",
                          })
                          .children(value === "light" ? "Light" : "Dark")
                      )
                    )
                )
              : null
          ),
      })
    ),
})

it("a radio group keeps its choice after the menu closes", () =>
  mounted(App, (app) =>
    Effect.gen(function* () {
      const dark = () =>
        [...app.querySelectorAll('[role="menuitemradio"]')].find(
          (item) => item.textContent === "Dark"
        )!
      dark().dispatchEvent(new MouseEvent("click", { bubbles: true }))
      yield* tick
      expect(dark().getAttribute("aria-checked")).toBe("true")
      app.querySelector<HTMLElement>(".close")!.click()
      yield* tick
      yield* tick
      expect(app.querySelector('[role="menuitemradio"]')).toBeNull()
      app.querySelector<HTMLElement>(".open")!.click()
      yield* tick
      expect(dark().getAttribute("aria-checked")).toBe("true")
    })
  ))
