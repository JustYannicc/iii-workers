import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { fileKey } from "@ui-sdk/core/renderer"
import { Effect, Schema } from "effect"
import { expect, test, vi } from "vitest"
import { FileInput } from "../src/file-input"
import { mounted, tick } from "./helpers"

test("an item's remove button names its file, with no warning", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const file = new File(["hi"], "a.txt", { type: "text/plain" })
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      FileInput(h, {
        props: { multiple: true, defaultValue: [file] },
        view: (input) =>
          input.root(h.div).children(
            input
              .list(h.div)
              .attr("aria-label", "Files")
              .children(
                ...input.stateOf("list").value.map((file) => {
                  const item = { file, value: fileKey(file) }
                  return input
                    .item(h.div.key(item.value), item)
                    .class("row")
                    .children(input.itemRemove(h.button, item))
                })
              ),
            input.input(h.input)
          ),
      }),
  })
  await mounted(App, (root) =>
    Effect.sync(() => {
      expect(
        root.querySelector(".row button")?.getAttribute("aria-label")
      ).toBe("Remove a.txt")
    })
  )
  expect(warn).not.toHaveBeenCalled()
  warn.mockRestore()
})

test("a remove button follows its item's file when it changes", () => {
  const first = new File(["hi"], "a.txt", { type: "text/plain" })
  const second = new File(["yo"], "b.txt", { type: "text/plain" })
  const files = [first, second]
  const Message = UiSchema.TaggedEnum({ Next: {} })
  const App = Html.component({
    name: "App",
    model: Schema.Number,
    message: Message,
  }).make({
    init: () => 0,
    update: ($) => $.set(1),
    view: (h, index) =>
      h.div.children(
        h.button.class("next").on("click", () => Message.Next()),
        FileInput(h, {
          props: { multiple: true, defaultValue: files },
          view: (input) => {
            const item = { file: files[index]!, value: "only" }
            return input
              .root(h.div)
              .children(
                input
                  .item(h.div, item)
                  .children(input.itemRemove(h.button.class("remove"), item)),
                input.input(h.input)
              )
          },
        })
      ),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      const label = () =>
        root.querySelector(".remove")?.getAttribute("aria-label")
      expect(label()).toBe("Remove a.txt")
      root.querySelector<HTMLElement>(".next")!.click()
      yield* tick
      expect(label()).toBe("Remove b.txt")
    })
  )
})
