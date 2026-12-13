import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Checkbox, CheckboxGroup } from "../src/checkbox"
import { contents } from "../src/primitive"
import { mounted } from "./helpers"

const pages = [
  ["a", "b", "c"],
  ["d", "e", "f"],
]

const Message = UiSchema.TaggedEnum({
  Paged: { page: Schema.Number },
  Selected: { selected: Schema.Array(Schema.String) },
})

const Rows = Html.component({
  name: "Rows",
  model: Schema.Struct({
    page: Schema.Number,
    selected: Schema.Array(Schema.String),
  }),
  message: Message,
}).make({
  init: () => ({ page: 0, selected: [] }),
  update: ($, message) =>
    Message.match(message, {
      Paged: ({ page }) => $.evolve({ page }),
      Selected: ({ selected }) => $.evolve({ selected }),
    }),
  view: (h, model) => {
    const rows = pages[model.page]!
    const checked = model.selected.filter((id) => rows.includes(id))
    return h.div.children(
      ...pages.map((_, page) =>
        h.button
          .key(String(page))
          .class(`page-${page}`)
          .on("click", () => Message.Paged({ page }))
          .children(`Page ${page}`)
      ),
      CheckboxGroup(h, {
        props: { value: checked, allValues: rows },
        onEmit: (event) =>
          event._tag === "ValueChange"
            ? Message.Selected({ selected: event.args[0] as string[] })
            : undefined,
        view: (group) =>
          group
            .group(h.div)
            .attr("aria-label", "Rows")
            .children(
              Checkbox(h, {
                key: "all",
                props: {
                  parent: true,
                  disabled: rows.length === 0,
                  group: () => group.api,
                },
                view: (checkbox) =>
                  checkbox
                    .root(h.button)
                    .attr("aria-label", "All")
                    .children(checkbox.indicator(h.span).children("x")),
              }),
              ...rows.map((id) =>
                Checkbox(h, {
                  key: id,
                  props: { value: id, group: () => group.api },
                  view: (checkbox) =>
                    checkbox.root(h.button).attr("aria-label", id),
                })
              )
            ),
      })
    )
  },
})

const settle = Effect.promise(
  () => new Promise((resolve) => setTimeout(resolve, 10))
)

test("grouped checkboxes show the group's value after the page of rows changes", () =>
  mounted(Rows, (app) =>
    Effect.gen(function* () {
      const box = (label: string) =>
        app.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
      box("a").click()
      yield* settle
      box("b").click()
      yield* settle
      app.querySelector<HTMLElement>(".page-1")!.click()
      yield* settle
      app.querySelector<HTMLElement>(".page-0")!.click()
      yield* settle
      expect(
        ["All", "a", "b", "c"].map((label) =>
          box(label).getAttribute("aria-checked")
        )
      ).toEqual(["mixed", "true", "true", "false"])
    })
  ))

const Named = Html.component({
  name: "Named",
  model: Schema.Boolean,
  message: Schema.TaggedUnion({ Changed: {} }),
}).make({
  init: () => false,
  update: ($) => $.set(true),
  view: (h, changed) =>
    h.form.children(
      h.button
        .class("change")
        .attr("type", "button")
        .on("click", () => ({ _tag: "Changed" as const }))
        .children("Change"),
      CheckboxGroup(h, {
        props: changed ? { disabled: true, name: "toppings" } : {},
        view: (group) =>
          contents(h).children(
            group
              .group(h.div)
              .attr("aria-label", "Toppings")
              .children(
                Checkbox(h, {
                  key: "cheese",
                  props: { value: "cheese", group: () => group.api },
                  view: (checkbox) =>
                    contents(h).children(
                      checkbox.root(h.button).attr("aria-label", "Cheese"),
                      checkbox.input(h.input)
                    ),
                })
              ),
            group.groupInput(h.input)
          ),
      })
    ),
})

test("a checkbox group disabled and named after mount disables and names its checkboxes", () =>
  mounted(Named, (app) =>
    Effect.gen(function* () {
      app.querySelector<HTMLElement>(".change")!.click()
      yield* settle
      const checkbox = app.querySelector('[role="checkbox"]')!
      const input = app.querySelector<HTMLInputElement>(
        '[data-slot="checkbox-input"]'
      )!
      expect([
        checkbox.getAttribute("aria-disabled"),
        input.disabled,
        input.name,
      ]).toEqual(["true", true, "toppings"])
    })
  ))
