import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Collapsible } from "../src/collapsible"
import { createPopoverController, Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

const Message = UiSchema.TaggedEnum({ Clicked: {} })

// A collapsible whose trigger has the user's click handler, set with `options`.
const collapsible = (calls: string[], options?: { preventDefault: true }) =>
  Html.component({
    name: "App",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Collapsible(h, {
        props: { onOpenChange: (open) => void calls.push(`open:${open}`) },
        view: (c) =>
          c.root(h.div).children(
            c
              .trigger(h.button)
              .on(
                "click",
                () => {
                  calls.push("user")
                  return options ? Message.Clicked() : undefined
                },
                options
              )
              .children("Details"),
            c.present("panel") ? c.panel(h.div).children("Panel") : null
          ),
      }),
  })

describe("event handlers", () => {
  test("a user's handler runs before the part's, and preventDefault() skips the part's", () => {
    const calls: string[] = []
    return mounted(collapsible(calls), (root) =>
      Effect.gen(function* () {
        root.querySelector("button")!.click()
        yield* tick
        expect(calls).toEqual(["user", "open:true"])
      })
    )
  })

  test("a user's handler set with preventDefault skips the part's", () => {
    const calls: string[] = []
    return mounted(collapsible(calls, { preventDefault: true }), (root) =>
      Effect.gen(function* () {
        root.querySelector("button")!.click()
        yield* tick
        expect(calls).toEqual(["user"])
        expect(
          root.querySelector("button")!.getAttribute("aria-expanded")
        ).toBe("false")
      })
    )
  })

  test("Escape in a nested popup closes only the innermost", async () => {
    const outer = createPopoverController()
    const inner = createPopoverController()
    const App = Html.component({
      name: "App",
      model: Schema.Null,
      message: Schema.Never,
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        Popover(h, {
          props: { controller: outer },
          view: (o) =>
            contents(h).children(
              o.trigger(h.button).children("Outer"),
              o.present("content")
                ? o.content(h.div).children(
                    o.title(h.h2).children("Outer title"),
                    Popover(h, {
                      props: { controller: inner },
                      view: (i) =>
                        contents(h).children(
                          i.trigger(h.button).children("Inner"),
                          i.present("content")
                            ? i
                                .content(h.div)
                                .children(
                                  i.title(h.h2).children("Inner title"),
                                  h.input.attr("aria-label", "Name")
                                )
                            : null
                        ),
                    })
                  )
                : null
            ),
        }),
    })
    const dialogs = () =>
      [...document.querySelectorAll('[role="dialog"]')].map(
        (el) => el.querySelector("h2")!.textContent
      )
    await mounted(App, () =>
      Effect.gen(function* () {
        void outer.open()
        yield* tick
        void inner.open()
        yield* tick
        expect(dialogs()).toEqual(["Outer title", "Inner title"])
        const input = document.querySelector<HTMLInputElement>(
          'input[aria-label="Name"]'
        )!
        input.focus()
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        )
        yield* tick
        expect(dialogs()).toEqual(["Outer title"])
        expect(outer.isOpen()).toBe(true)
        expect(inner.isOpen()).toBe(false)
      })
    )
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
  })
})
