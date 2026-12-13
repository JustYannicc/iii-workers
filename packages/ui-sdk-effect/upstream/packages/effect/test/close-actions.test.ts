// A dialog's Close action and a toast's buttons hear how they were pressed,
// like Button's action, for the changes they make after an `await`.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Dialog, type DialogCloseActionDetails } from "../src/dialog"
import { withSource } from "../src/observe"
import { contents } from "../src/primitive"
import { createToaster, ToastRegion } from "../src/toast"
import { mounted, tick } from "./helpers"

// happy-dom has no ResizeObserver, which a toast measures itself with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

const buttonNamed = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === name
  )!

test("a dialog's Close action hears how it was pressed", () => {
  const sources: string[] = []
  const save = (
    _event: Event | undefined,
    { source }: DialogCloseActionDetails
  ) => sources.push(source)
  const Draft = Html.component({
    name: "Draft",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Dialog(h, {
        props: { defaultOpen: true },
        view: (dialog) =>
          contents(h).children(
            dialog.present("content")
              ? dialog
                  .content(h.div)
                  .children(
                    dialog.title(h.h2).children("Draft"),
                    dialog.close(h.button, { action: save }).children("Save")
                  )
              : null
          ),
      }),
  })
  return mounted(Draft, () =>
    Effect.sync(() => {
      withSource("agent", () => buttonNamed("Save").click())
      expect(sources).toEqual(["agent"])
    })
  )
})

test("a toast's action and cancel buttons hear how they were pressed", () => {
  const sources: string[] = []
  const toaster = createToaster()
  const Region = Html.component({
    name: "Region",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      ToastRegion(h, {
        props: { toaster },
        view: (region) =>
          region.region(h.section).children(
            region.list(h.ol).children(
              ...region.stateOf("region").toasts.map(({ toast }) =>
                region.root(h.li.key(toast.id), { id: toast.id }).children(
                  region
                    .title(h.div, { id: toast.id })
                    .children(String(toast.title)),
                  toast.action
                    ? region
                        .action(h.button, {
                          id: `${toast.id}-action`,
                          toast: toast.id,
                        })
                        .children(String(toast.action.label))
                    : null,
                  toast.cancel
                    ? region
                        .close(h.button, {
                          id: `${toast.id}-close`,
                          toast: toast.id,
                          action: toast.cancel.onCancel,
                        })
                        .children(String(toast.cancel.label))
                    : null
                )
              )
            )
          ),
      }),
  })
  return mounted(Region, () =>
    Effect.gen(function* () {
      toaster("Deleted", {
        duration: Infinity,
        action: {
          label: "Undo",
          onAction: (_event, { source }) => sources.push(`undo:${source}`),
        },
      })
      toaster("Saved", {
        duration: Infinity,
        cancel: {
          label: "Keep",
          onCancel: (_event, { source }) => sources.push(`keep:${source}`),
        },
      })
      yield* tick
      withSource("agent", () => buttonNamed("Undo").click())
      withSource("keyboard", () => buttonNamed("Keep").click())
      expect(sources).toEqual(["undo:agent", "keep:keyboard"])
    })
  )
})
