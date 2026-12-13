// A form with `method="dialog"` closes the popup it's in with its
// submitter's value, though Effect UI's host cancels every such submit.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Dialog } from "../src/dialog"
import { createPopoverController, Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

type Change = [string, boolean, string | undefined, string | undefined]

const form = (h: Html.H<never>, value: string) =>
  h.form
    .attr("method", "dialog")
    .children(h.button.attr("value", value).children(value))

// A dialog open from the start, with a form, and a popover inside it with a
// form of its own.
const app = (changes: Array<Change>) => {
  const heard =
    (name: string) => (event: { _tag: string; args: ReadonlyArray<any> }) => {
      if (event._tag === "OpenChange") {
        const [open, details] = event.args
        changes.push([name, open, details?.reason, details?.returnValue])
      }
      return undefined
    }
  return Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Dialog(h, {
        props: { defaultOpen: true },
        onEmit: heard("dialog"),
        view: (dialog) =>
          contents(h).children(
            dialog.present("content")
              ? dialog.content(h.div).children(
                  dialog.title(h.h2).children("Edit"),
                  form(h, "save"),
                  Popover(h, {
                    onEmit: heard("popover"),
                    view: (popover) =>
                      contents(h).children(
                        popover.trigger(h.button).children("More"),
                        popover.present("content")
                          ? popover.content(h.div).children(form(h, "archive"))
                          : null
                      ),
                  })
                )
              : null
          ),
      }),
  })
}

const buttonNamed = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === name
  )!

const submit = (value: string) => {
  const button = buttonNamed(value)
  button.form!.requestSubmit(button)
}

test("a form with method dialog closes the dialog with its submitter's value, once", () => {
  const changes: Array<Change> = []
  return mounted(app(changes), () =>
    Effect.gen(function* () {
      submit("save")
      yield* tick
      expect(changes).toEqual([["dialog", false, "close-press", "save"]])
    })
  )
})

test("a form with method dialog in a popover inside the dialog closes only the popover", () => {
  const changes: Array<Change> = []
  return mounted(app(changes), () =>
    Effect.gen(function* () {
      buttonNamed("More").click()
      yield* tick
      changes.splice(0)
      submit("archive")
      yield* tick
      expect(changes).toEqual([["popover", false, "close-press", "archive"]])
    })
  )
})

// Like the docs' editor: a popover a controller opens, whose form submits
// through the app's own handler.
test("a popover a controller opened resolves with the submitter of its form with method dialog", () => {
  const controller = createPopoverController()
  const Editor = Html.component({
    name: "Editor",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Popover(h, {
        props: { controller },
        view: (popover) =>
          contents(h).children(
            popover.present("content")
              ? popover.content(h.div).children(
                  h.form
                    .attr("method", "dialog")
                    .on("submit", () => undefined)
                    .children(h.button.attr("value", "save").children("save"))
                )
              : null
          ),
      }),
  })
  return mounted(Editor, () =>
    Effect.gen(function* () {
      const result = controller.open()
      yield* tick
      submit("save")
      const { reason, returnValue } = yield* Effect.promise(() => result)
      expect([reason, returnValue]).toEqual(["close-press", "save"])
      expect(controller.isOpen()).toBe(false)
    })
  )
})
