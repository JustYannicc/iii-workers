import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Button } from "../src/button"
import { FileInput } from "../src/file-input"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { mounted } from "./helpers"

// Each trigger goes on a Button's element, as Solid's `render` puts it there.
const Page = Html.component({
  name: "Page",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div(
      Popover(h, {
        key: "popover",
        view: (popover) =>
          contents(h).children(
            Button(h, {
              view: (button) =>
                popover
                  .trigger(button.root(h.button), { disabled: true })
                  .children("Open"),
            }),
            popover.present("content")
              ? popover.content(h.div).children("Content")
              : null
          ),
      }),
      FileInput(h, {
        key: "files",
        props: { disabled: true },
        view: (files) =>
          files.root(h.div).children(
            Button(h, {
              view: (button) =>
                files.trigger(button.root(h.button)).children("Choose files"),
            })
          ),
      })
    ),
})

it("a disabled part rendered on a Button's element disables the button", () =>
  mounted(Page, (app) =>
    Effect.sync(() => {
      const buttons = [...app.querySelectorAll("button")]
      expect(buttons.map((button) => button.textContent)).toEqual([
        "Open",
        "Choose files",
      ])
      for (const button of buttons) {
        expect(button.disabled).toBe(true)
      }
    })
  ))
