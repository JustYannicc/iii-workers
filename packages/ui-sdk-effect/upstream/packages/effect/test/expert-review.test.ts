import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { formInputs, Listbox } from "../src/listbox"
import { mounted, tick } from "./helpers"

const Message = UiSchema.TaggedEnum({ Multiple: {} })

test("a form gets every value once multiple turns on", () => {
  const App = Html.component({
    name: "App",
    model: Schema.Boolean,
    message: Message,
  }).make({
    init: () => false,
    update: ($) => $.set(true),
    view: (h, multiple) =>
      h.div.children(
        h.button.on("click", () => Message.Multiple()).children("Multiple"),
        h.form.children(
          Listbox(h, {
            props: (multiple
              ? { name: "choice", multiple: true, value: ["a", "b"] }
              : { name: "choice", value: "a" }) as never,
            view: (listbox) =>
              listbox
                .root(h.div)
                .attr("aria-label", "Choice")
                .children(
                  listbox.item(h.div.key("a"), { value: "a" }).children("A"),
                  listbox.item(h.div.key("b"), { value: "b" }).children("B"),
                  ...formInputs(h, listbox)
                ),
          })
        )
      ),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      const form = root.querySelector("form")!
      expect(new FormData(form).getAll("choice")).toEqual(["a"])
      root.querySelector("button")!.click()
      yield* tick
      expect(new FormData(form).getAll("choice")).toEqual(["a", "b"])
    })
  )
})
