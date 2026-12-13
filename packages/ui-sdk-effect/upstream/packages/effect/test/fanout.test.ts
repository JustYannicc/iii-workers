import { Html } from "effect/ui/html"
import { press } from "@ui-sdk/core/renderer"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { budgets } from "../../../tests/perf/budgets"
import { Menu, menuCheckable } from "../src/menu"
import { contents, type PartsOf } from "../src/primitive"
import { mounted, tick } from "./helpers"

const MenuWithChecks = Menu.with(menuCheckable)

// Core's fan-out holds: a `lazy` piece builds again only when a key it read
// of its part changes. Each build counts as a render, with the same bound at
// every size, so work that grows with the item count fails at the larger one.
type MenuParts = PartsOf<typeof MenuWithChecks>
type Instance = MenuParts["instance"]

const keys = ["checked", "highlighted", "disabled", "open", "selected"]

for (const n of [10, 500]) {
  test(`a highlight change renders two items that read it, and none that don't (n=${n})`, () => {
    const renders = { watched: 0, plain: 0 }
    // Half the items read the highlight, like an item that shows an arrow beside it.
    const item = (
      h: Html.H<never>,
      menu: MenuParts,
      value: string,
      i: number
    ) => {
      const part = { value }
      if (i % 2) {
        renders.watched++
        return menu
          .item(h.div.key(value), part)
          .class(menu.stateOf("item", part).highlighted ? "highlighted" : "")
      }
      renders.plain++
      return menu
        .item(h.div.key(value), part)
        .class(menu.stateOf("item", part).disabled ? "disabled" : "")
    }
    const App = Html.component({
      name: "App",
      model: Schema.Null,
      message: Schema.Never,
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        MenuWithChecks(h, {
          props: { defaultOpen: true },
          view: (menu) =>
            contents(h).children(
              menu.present("content")
                ? menu
                    .content(h.div)
                    .children(
                      ...Array.from({ length: n }, (_, i) =>
                        menu.lazy(h, item, `item-${i}`, i)
                      )
                    )
                : null
            ),
        }),
    })
    return mounted(App, () =>
      Effect.gen(function* () {
        const arrowDown = () =>
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              bubbles: true,
              cancelable: true,
            })
          )
        document.querySelector<HTMLElement>('[role="menu"]')!.focus()
        arrowDown()
        yield* tick
        renders.watched = renders.plain = 0
        for (let step = 0; step < 10; step++) {
          arrowDown()
          yield* tick
        }
        expect(renders.plain).toBe(budgets["menu.arrow-key"].renders.plain)
        expect(renders.watched).toBeLessThanOrEqual(
          budgets["menu.arrow-key"].renders.watched
        )
      })
    )
  })

  test(`a checkbox toggle re-renders its item and its indicator only (n=${n})`, () => {
    const rendered = new Set<string>()
    let instance!: Instance
    // Reads every key, like a view that shows them all.
    const watch = (
      h: Html.H<never>,
      menu: MenuParts,
      key: string,
      slot: "item" | "checkbox-item" | "item-indicator",
      json: string
    ) => {
      const props = JSON.parse(json)
      const state = menu.stateOf(slot, props) as Record<string, unknown>
      for (const name of keys) {
        void state[name]
      }
      rendered.add(`${slot} ${json}`)
      const part =
        slot === "item"
          ? menu.item
          : slot === "checkbox-item"
            ? menu.checkboxItem
            : menu.itemIndicator
      return (
        part as (el: unknown, props: unknown) => ReturnType<typeof menu.item>
      )(h.div.key(key), props)
    }
    const piece = (
      h: Html.H<never>,
      menu: MenuParts,
      slot: "item" | "checkbox-item" | "item-indicator",
      props: Record<string, unknown>
    ) => {
      const json = JSON.stringify(props)
      return menu.lazy(h, watch, `${slot} ${json}`, slot, json)
    }
    const App = Html.component({
      name: "App",
      model: Schema.Null,
      message: Schema.Never,
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        MenuWithChecks(h, {
          view: (menu) => {
            instance = menu.instance
            return contents(h).children(
              ...Array.from({ length: n }, (_, i) =>
                piece(h, menu, "item", { value: `item-${i}` })
              ),
              piece(h, menu, "checkbox-item", { value: "wrap" }),
              piece(h, menu, "item-indicator", {
                id: "wrap-check",
                item: "checkbox-item",
                itemKey: "wrap",
              }),
              piece(h, menu, "checkbox-item", { value: "minimap" }),
              piece(h, menu, "item-indicator", {
                id: "minimap-check",
                item: "checkbox-item",
                itemKey: "minimap",
              })
            )
          },
        }),
    })
    return mounted(App, () =>
      Effect.gen(function* () {
        rendered.clear()
        press(instance.part("checkbox-item", { value: "wrap" }))?.()
        yield* tick
        expect(rendered.size).toBeLessThanOrEqual(
          budgets["menu.checkbox"].notified
        )
        expect([...rendered].sort()).toEqual([
          'checkbox-item {"value":"wrap"}',
          'item-indicator {"id":"wrap-check","item":"checkbox-item","itemKey":"wrap"}',
        ])
      })
    )
  })
}
