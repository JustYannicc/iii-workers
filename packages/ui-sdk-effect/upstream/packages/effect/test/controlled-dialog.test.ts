// A dialog or drawer its parent opens through `open` writes no state of its
// own while Effect UI hands the option over, and without a title a dialog is
// named after its trigger.
import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { AlertDialog } from "../src/alert-dialog"
import { Dialog } from "../src/dialog"
import { Drawer } from "../src/drawer"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

// happy-dom has no ResizeObserver, which a drawer measures itself with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// What core's development build recorded writing while options were handed over.
const relays = () =>
  (globalThis as Record<symbol, { relays?: unknown[] } | undefined>)[
    Symbol.for("ui-sdk.devtools.history@1")
  ]?.relays ?? []

const Message = UiSchema.TaggedEnum({
  Set: { open: Schema.Boolean },
  Snapped: { open: Schema.Boolean, snapPoints: Schema.Array(Schema.Number) },
})
type Msg = typeof Message.Type
const Model = Schema.Struct({
  open: Schema.Boolean,
  snapPoints: Schema.Array(Schema.Number),
})
type Model = typeof Model.Type

// A parent whose `open` (and snap points) the test sets through buttons.
const parent = (
  view: (h: Html.H<Msg>, model: Model) => View.Content<Msg, any>,
  snapPoints: ReadonlyArray<number> = []
) =>
  Html.component({ name: "Parent", model: Model, message: Message }).make({
    init: () => ({ open: false, snapPoints }),
    update: ($, message) =>
      Message.match(message, {
        Set: ({ open }) => $.evolve({ open }),
        Snapped: ({ open, snapPoints }) => $.set({ open, snapPoints }),
      }),
    view: (h, model) =>
      h.div.children(
        h.button
          .class("set-open")
          .on("click", () => Message.Set({ open: true })),
        h.button
          .class("set-closed")
          .on("click", () => Message.Set({ open: false })),
        h.button
          .class("set-snapped")
          .on("click", () =>
            Message.Snapped({ open: true, snapPoints: [0.25, 1] })
          ),
        view(h, model)
      ),
  })

const press = (root: HTMLElement, name: string) =>
  root.querySelector<HTMLElement>(`.${name}`)!.click()

const dialogs = {
  dialog: (h: Html.H<Msg>, { open }: Model) =>
    Dialog(h, {
      props: { open },
      view: (dialog) =>
        contents(h).children(
          dialog.trigger(h.button).children("Edit profile"),
          dialog.present("content")
            ? dialog.content(h.div).children("Body")
            : null
        ),
    }),
  "alert dialog": (h: Html.H<Msg>, { open }: Model) =>
    AlertDialog(h, {
      props: { open },
      view: (dialog) =>
        contents(h).children(
          dialog.trigger(h.button).children("Edit profile"),
          dialog.present("content")
            ? dialog.content(h.div).children("Body")
            : null
        ),
    }),
}

for (const [name, view] of Object.entries(dialogs)) {
  test(`an untitled ${name} opened through its prop is named after its trigger and records no relays`, () => {
    relays().splice(0)
    return mounted(parent(view), (root) =>
      Effect.gen(function* () {
        press(root, "set-open")
        yield* tick
        const content = document.querySelector(
          '[role="dialog"], [role="alertdialog"]'
        )!
        expect(content.getAttribute("aria-label")).toBe("Edit profile")
        expect(relays()).toEqual([])
      })
    )
  })
}

test("a drawer opened through its prop records no relays and opens at its default snap point each time", () => {
  relays().splice(0)
  const App = parent((h, { open }) =>
    Drawer(h, {
      props: { open },
      view: (drawer) =>
        contents(h).children(
          drawer.trigger(h.button).children("Edit profile"),
          drawer.present("content")
            ? drawer.content(h.div).children("Body")
            : null
        ),
    })
  )
  return mounted(App, (root) =>
    Effect.gen(function* () {
      for (const _ of [1, 2]) {
        press(root, "set-open")
        yield* tick
        expect(
          document
            .querySelector('[role="dialog"]')!
            .getAttribute("data-snap-point")
        ).toBe("content")
        press(root, "set-closed")
        yield* tick
      }
      expect(relays()).toEqual([])
    })
  )
})

test("a drawer opened with new snap points renders at the first of them, as modal as it is there, at once", () => {
  relays().splice(0)
  const rendered: string[] = []
  const App = parent(
    (h, { open, snapPoints }) =>
      Drawer(h, {
        props: { open, snapPoints: [...snapPoints], modalAbove: 0.25 },
        view: (drawer) => {
          if (drawer.present("content")) {
            const state = drawer.stateOf("content")
            rendered.push(`${state.snapPoint} ${state.modal}`)
          }
          return contents(h).children(
            drawer.trigger(h.button).children("Edit profile"),
            drawer.present("content")
              ? drawer.content(h.div).children("Body")
              : null
          )
        },
      }),
    [0.5, 1]
  )
  return mounted(App, (root) =>
    Effect.gen(function* () {
      press(root, "set-snapped")
      yield* tick
      expect(rendered[0]).toBe("0.25 false")
      expect(relays()).toEqual([])
    })
  )
})
