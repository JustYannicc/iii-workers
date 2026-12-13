import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { selectAllKey } from "@ui-sdk/core/renderer"
import { Effect, Schema } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Combobox, comboboxSelectAll } from "../src/combobox"
import { Command } from "../src/command"
import { contents } from "../src/primitive"
import { Select, selectSelectAll } from "../src/select"
import { mounted, tick } from "./helpers"

const ComboboxWithSelectAll = Combobox.with(comboboxSelectAll)

const SelectWithSelectAll = Select.with(selectSelectAll)

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  warn.mockRestore()
})

const component = (view: (h: Html.H<never>) => View.Child<never, never>) =>
  Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view,
  })

it("a command in a group its own view function renders reads its group", () =>
  mounted(
    component((h) =>
      Command(h, {
        view: (command) => {
          // A group the app wraps in a function of its own, given attributes.
          const group = (
            attrs: { class: string },
            ...children: Array<View.Input<never, never>>
          ) =>
            command
              .group(h.div, { id: "fruit" })
              .class(attrs.class)
              .children(...children)
          return command.root(h.div).children(
            command.input(h.input).attr("aria-label", "Search"),
            command.list(h.div).children(
              group(
                { class: "group" },
                command
                  .item(h.div, {
                    id: "a",
                    value: "a",
                    label: "Alpha",
                    group: "fruit",
                  })
                  .children("Alpha")
              )
            )
          )
        },
      })
    ),
    (app) =>
      Effect.sync(() => {
        expect(app.querySelectorAll(".group [role=option]").length).toBe(1)
        expect(warn).not.toHaveBeenCalled()
      })
  ))

it("a select's select-all in a group reads its group", () =>
  mounted(
    component((h) =>
      SelectWithSelectAll(h, {
        props: { multiple: true, defaultOpen: true },
        view: (select) => {
          const all = { id: selectAllKey("fruit") }
          return contents(h).children(
            select.trigger(h.button).attr("aria-label", "Fruit"),
            select.present("content")
              ? select.content(h.div).children(
                  select
                    .group(h.div, { id: "fruit" })
                    .class("group")
                    .children(
                      select.present("select-all", all)
                        ? select
                            .selectAll(h.div.key("all"), all)
                            .children("All")
                        : null,
                      select
                        .item(h.div.key("a"), {
                          value: "a",
                          label: "Apple",
                          group: "fruit",
                        })
                        .children("Apple")
                    )
                )
              : null
          )
        },
      })
    ),
    (app) =>
      Effect.sync(() => {
        expect(app.querySelectorAll(".group [role=option]").length).toBe(2)
        expect(warn).not.toHaveBeenCalled()
      })
  ))

it("a combobox's select-all in a group reads its group", () =>
  mounted(
    component((h) =>
      ComboboxWithSelectAll(h, {
        props: { multiple: true, defaultOpen: true },
        view: (combobox) => {
          const all = { id: selectAllKey("fruit") }
          return contents(h).children(
            combobox.input(h.input).attr("aria-label", "Fruit"),
            combobox.present("content")
              ? combobox.content(h.div).children(
                  combobox.list(h.div).children(
                    combobox
                      .group(h.div, { id: "fruit" })
                      .class("group")
                      .children(
                        combobox.present("select-all", all)
                          ? combobox
                              .selectAll(h.div.key("all"), all)
                              .children("All")
                          : null,
                        combobox
                          .item(h.div.key("a"), {
                            value: "a",
                            label: "Apple",
                            group: "fruit",
                          })
                          .children("Apple")
                      )
                  )
                )
              : null
          )
        },
      })
    ),
    (app) =>
      Effect.sync(() => {
        expect(app.querySelectorAll(".group [role=option]").length).toBe(2)
        expect(warn).not.toHaveBeenCalled()
      })
  ))

const Renamed = UiSchema.TaggedEnum({ Renamed: {} })

const Groups = Html.component({
  name: "Groups",
  model: Schema.String,
  message: Renamed,
}).make({
  init: () => "first",
  update: () => "second",
  view: (h, id) =>
    h.div.children(
      h.button.class("rename").on("click", () => Renamed.Renamed()),
      Command(h, {
        view: (command) =>
          command.root(h.div).children(
            command.input(h.input).attr("aria-label", "Search"),
            command.list(h.div).children(
              command.group(h.div.key(id), { id }).children(
                command
                  .item(h.div, {
                    id: "apple",
                    value: "apple",
                    label: "Apple",
                    group: id,
                  })
                  .children("Apple")
              )
            )
          ),
      })
    ),
})

it("a command keeps up with a group whose id changes", () =>
  mounted(Groups, (app) =>
    Effect.gen(function* () {
      app.querySelector<HTMLElement>(".rename")!.click()
      yield* tick
      const input = app.querySelector("input")!
      input.value = "ap"
      input.dispatchEvent(new InputEvent("input", { bubbles: true }))
      yield* tick
      expect(app.querySelector<HTMLElement>("[role=group]")!.hidden).toBe(false)
    })
  ))
