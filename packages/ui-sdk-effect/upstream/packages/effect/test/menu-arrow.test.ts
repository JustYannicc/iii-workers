// A menu's arrow, which comes with `Menu.with(menuArrow)`.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Menu, menuArrow } from "../src/menu"
import { contents } from "../src/primitive"
import { mounted } from "./helpers"

const page = (view: (h: Html.H<never>) => unknown) =>
  Html.component({
    name: "Page",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: view as never,
  })

it("a menu's arrow comes with menuArrow, hidden from assistive technology", () => {
  const MenuWithArrow = Menu.with(menuArrow)
  expect("arrow" in Menu).toBe(false)
  const app = page((h) =>
    MenuWithArrow(h, {
      props: { defaultOpen: true },
      view: (menu) =>
        contents(h).children(
          menu.trigger(h.button).children("Share"),
          menu.present("content")
            ? menu
                .content(h.div)
                .children(
                  menu.present("arrow") ? menu.arrow(h.div) : null,
                  menu.item(h.div, { value: "copy" }).children("Copy link")
                )
            : null
        ),
    })
  )
  return mounted(app, (root) =>
    Effect.sync(() => {
      const arrow = root.querySelector<HTMLElement>('[data-slot="menu-arrow"]')!
      expect(arrow.parentElement!.getAttribute("data-slot")).toBe(
        "menu-content"
      )
      expect(arrow.getAttribute("aria-hidden")).toBe("true")
      expect(arrow.hasAttribute("data-open")).toBe(true)
      expect(arrow.getAttribute("role")).toBeNull()
    })
  )
})
