import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Menu, menuContextTrigger } from "../src/menu"
import { contents } from "../src/primitive"
import { mounted } from "./helpers"

const MenuWithContextTrigger = Menu.with(menuContextTrigger)

Object.defineProperty(navigator, "platform", {
  value: "MacIntel",
  configurable: true,
})

const App = Html.component({
  name: "App",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    MenuWithContextTrigger(h, {
      props: { defaultOpen: true },
      view: (menu) =>
        contents(h).children(
          menu.contextTrigger(h.div).children("Canvas"),
          menu.present("content")
            ? menu
                .content(h.div)
                .children(
                  menu
                    .item(h.div, { value: "duplicate", shortcut: "mod+d" })
                    .children("Duplicate")
                )
            : null
        ),
    }),
})

it("a menu opened only from its context trigger writes Apple shortcuts", () =>
  mounted(App, (app) =>
    Effect.sync(() => {
      expect(
        app
          .querySelector('[role="menuitem"]')!
          .getAttribute("aria-keyshortcuts")
      ).toBe("Meta+D")
    })
  ))
