// A viewport the app places around a dialog's content, given `placed: true`.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Dialog } from "../src/dialog"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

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

const viewported = (keepMounted: boolean) => {
  const viewport = { placed: true, keepMounted }
  return page((h) =>
    Dialog(h, {
      view: (dialog) =>
        contents(h).children(
          dialog.trigger(h.button).children("Read terms"),
          dialog.present("viewport", viewport)
            ? dialog
                .viewport(h.div, viewport)
                .children(
                  dialog.present("content")
                    ? dialog
                        .content(h.div)
                        .children(
                          dialog.title(h.h2).children("Terms of service"),
                          dialog.close(h.button).children("Close")
                        )
                    : null
                )
            : null
        ),
    })
  )
}

it("a viewport the app places holds the dialog's content, and goes into the top layer in its stead", () =>
  mounted(viewported(false), (root) =>
    Effect.gen(function* () {
      expect(root.querySelector('[data-slot="dialog-viewport"]')).toBeNull()
      root.querySelector("button")!.click()
      yield* tick
      const viewport = root.querySelector<HTMLElement>(
        '[data-slot="dialog-viewport"]'
      )!
      const content = viewport.querySelector<HTMLElement>(
        ':scope > [data-slot="dialog-content"]'
      )!
      expect(content.hasAttribute("data-viewport")).toBe(true)
      expect(viewport.hasAttribute("data-open")).toBe(true)
      expect(viewport.getAttribute("data-presentation")).toBe("dialog")
      expect(viewport.getAttribute("popover")).toBe("manual")
      expect(content.hasAttribute("popover")).toBe(false)
    })
  ))

it("a viewport kept mounted keeps the content in it, hidden, while the dialog is closed", () =>
  mounted(viewported(true), (root) =>
    Effect.sync(() => {
      const viewport = root.querySelector<HTMLElement>(
        '[data-slot="dialog-viewport"]'
      )!
      expect(viewport.hasAttribute("hidden")).toBe(true)
      expect(viewport.hasAttribute("data-closed")).toBe(true)
      expect(
        viewport.querySelector('[data-slot="dialog-content"][data-viewport]')
      ).not.toBeNull()
    })
  ))
