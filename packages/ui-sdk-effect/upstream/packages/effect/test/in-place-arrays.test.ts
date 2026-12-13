// A component follows its controlled list, in what it shows and submits, as
// the list is pushed into, spliced, copied or reordered. Effect UI models are
// immutable, so Solid's in-place store writes become new arrays.
import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { Accordion } from "../src/accordion"
import { Checkbox, CheckboxGroup } from "../src/checkbox"
import { Combobox } from "../src/combobox"
import { formInputs } from "../src/form-inputs"
import { Listbox } from "../src/listbox"
import { contents } from "../src/primitive"
import { Select } from "../src/select"
import { Toggle, ToggleGroup } from "../src/toggle"
import { Tree } from "../src/tree"
import { mounted, tick } from "./helpers"

const fruits = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "cherry", label: "Cherry" },
]

const Message = UiSchema.TaggedEnum({
  Pushed: { value: Schema.String },
  SplicedFirst: {},
  Copied: {},
  Reversed: {},
})
type Message = typeof Message.Type
type H = Html.H<Message>
type Render = (h: H, value: ReadonlyArray<string>) => View.Input<Message, any>

const app = (render: Render, initial: ReadonlyArray<string>) =>
  Html.component({
    name: "App",
    model: Schema.Array(Schema.String),
    message: Message,
  }).make({
    init: () => initial,
    update: ($, message) =>
      Message.match(message, {
        Pushed: ({ value }) => [...$.model, value],
        SplicedFirst: () => $.model.slice(1),
        Copied: () => [...$.model],
        Reversed: () => [...$.model].reverse(),
      }),
    view: (h, value) =>
      h.div.children(
        h.button
          .class("push-banana")
          .on("click", () => Message.Pushed({ value: "banana" })),
        h.button
          .class("push-cherry")
          .on("click", () => Message.Pushed({ value: "cherry" })),
        h.button.class("splice").on("click", () => Message.SplicedFirst()),
        h.button.class("copy").on("click", () => Message.Copied()),
        h.button.class("reverse").on("click", () => Message.Reversed()),
        h.form.children(render(h, value))
      ),
  })

const labelsWhere = (el: HTMLElement, selector: string, attribute: string) =>
  [...el.querySelectorAll(selector)]
    .filter((item) => item.getAttribute(attribute) === "true")
    .map((item) => item.textContent || item.getAttribute("aria-label"))

const labelsIn = (el: HTMLElement, selector: string) =>
  el.querySelector(selector)!.textContent!.split(", ").filter(Boolean)

// `shownReversed`, for the components that submit in their list's order, is
// what they show once that list of all three is reversed.
const components: Array<{
  name: string
  render: Render
  shown: (el: HTMLElement) => Array<string | null>
  submits: boolean
  shownReversed?: string[]
}> = [
  {
    name: "Listbox",
    render: (h, value) =>
      Listbox(h, {
        props: { multiple: true, name: "fruit", items: fruits, value },
        view: (listbox) =>
          contents(h).children(
            listbox
              .root(h.div)
              .attr("aria-label", "Fruit")
              .children(
                ...fruits.map((fruit) =>
                  listbox
                    .item(h.div.key(fruit.value), fruit)
                    .children(fruit.label)
                )
              ),
            ...formInputs(h, listbox)
          ),
      }),
    shown: (el) => labelsWhere(el, '[role="option"]', "aria-selected"),
    submits: true,
    // Its options keep their order on the page.
    shownReversed: ["Apple", "Banana", "Cherry"],
  },
  {
    name: "Select",
    render: (h, value) =>
      Select(h, {
        props: { multiple: true, name: "fruit", items: fruits, value },
        view: (select) =>
          contents(h).children(
            select
              .trigger(h.button)
              .attr("aria-label", "Fruit")
              .children(
                select.value(h.span).children(select.stateOf("value").label)
              ),
            ...formInputs(h, select)
          ),
      }),
    shown: (el) => labelsIn(el, '[data-slot="select-value"]'),
    submits: true,
    shownReversed: ["Cherry", "Banana", "Apple"],
  },
  {
    name: "Combobox",
    render: (h, value) =>
      Combobox(h, {
        props: { multiple: true, name: "fruit", items: fruits, value },
        view: (combobox) =>
          contents(h).children(
            h.output.children(
              combobox.value(h.span).children(combobox.stateOf("value").label)
            ),
            combobox.input(h.input).attr("aria-label", "Fruit"),
            ...formInputs(h, combobox)
          ),
      }),
    shown: (el) => labelsIn(el, "output"),
    submits: true,
    shownReversed: ["Cherry", "Banana", "Apple"],
  },
  {
    name: "ToggleGroup",
    render: (h, value) =>
      ToggleGroup(h, {
        props: { multiple: true, value: [...value] },
        view: (toggles) =>
          toggles.group(h.div).children(
            ...fruits.map((fruit) =>
              Toggle(h, {
                key: fruit.value,
                props: { group: () => toggles.api, value: fruit.value },
                view: (toggle) => toggle.root(h.button).children(fruit.label),
              })
            )
          ),
      }),
    shown: (el) => labelsWhere(el, "form button", "aria-pressed"),
    submits: false,
  },
  {
    name: "CheckboxGroup",
    render: (h, value) =>
      CheckboxGroup(h, {
        props: { name: "fruit", value: [...value] },
        view: (group) =>
          group.group(h.div).children(
            ...fruits.map((fruit) =>
              Checkbox(h, {
                key: fruit.value,
                props: { group: () => group.api, value: fruit.value },
                view: (checkbox) =>
                  contents(h).children(
                    checkbox.root(h.button).attr("aria-label", fruit.label),
                    checkbox.input(h.input)
                  ),
              })
            ),
            group.groupInput(h.input)
          ),
      }),
    shown: (el) => labelsWhere(el, '[role="checkbox"]', "aria-checked"),
    submits: true,
  },
  {
    name: "Accordion",
    render: (h, value) =>
      Accordion(h, {
        props: { multiple: true, value: [...value] },
        view: (accordion) =>
          accordion
            .root(h.div)
            .children(
              ...fruits.map(({ value, label }) =>
                accordion
                  .item(h.div.key(value), { value })
                  .children(
                    accordion
                      .header(h.h3, { value })
                      .children(
                        accordion.trigger(h.button, { value }).children(label)
                      ),
                    accordion.panel(h.div, { value }).children(`${label} panel`)
                  )
              )
            ),
      }),
    shown: (el) => labelsWhere(el, "form button", "aria-expanded"),
    submits: false,
  },
  {
    name: "Tree",
    render: (h, expanded) =>
      Tree(h, {
        props: {
          items: fruits.map((fruit) => ({
            ...fruit,
            children: [{ value: `${fruit.value}-seed`, label: "Seed" }],
          })),
          expanded: [...expanded],
        },
        view: (tree) =>
          tree
            .root(h.div)
            .attr("aria-label", "Fruit")
            .children(
              ...fruits.map(({ value, label }) => {
                const seed = `${value}-seed`
                return tree
                  .item(h.div.key(value), { value, parent: null, branch: true })
                  .children(
                    tree.label(h.span, { value }).children(label),
                    tree.present("group", { value })
                      ? tree
                          .group(h.div, { value })
                          .children(
                            tree
                              .item(h.div, { value: seed, parent: value })
                              .children(
                                tree
                                  .label(h.span, { value: seed })
                                  .children("Seed")
                              )
                          )
                      : null
                  )
              })
            ),
      }),
    shown: (el) =>
      [...el.querySelectorAll('[role="treeitem"][aria-expanded="true"]')].map(
        (item) => item.querySelector('[data-slot="tree-label"]')!.textContent
      ),
    submits: false,
  },
]

const click = (app: HTMLElement, name: string) =>
  Effect.gen(function* () {
    app.querySelector<HTMLElement>(`.${name}`)!.click()
    yield* tick
  })

const submitted = (app: HTMLElement) =>
  new FormData(app.querySelector("form")!).getAll("fruit")

describe.each(components)("$name", ({ render, shown, submits }) => {
  it("follows an item pushed into its list", () =>
    mounted(app(render, ["apple"]), (app) =>
      Effect.gen(function* () {
        expect(shown(app)).toEqual(["Apple"])
        yield* click(app, "push-banana")
        expect(shown(app)).toEqual(["Apple", "Banana"])
        if (submits) {
          expect(submitted(app)).toEqual(["apple", "banana"])
        }
      })
    ))

  it("follows an item spliced out of its list", () =>
    mounted(app(render, ["apple", "banana"]), (app) =>
      Effect.gen(function* () {
        expect(shown(app)).toEqual(["Apple", "Banana"])
        yield* click(app, "splice")
        expect(shown(app)).toEqual(["Banana"])
        if (submits) {
          expect(submitted(app)).toEqual(["banana"])
        }
      })
    ))

  it("follows its list replaced by an equal one, then pushed into", () =>
    mounted(app(render, ["apple"]), (app) =>
      Effect.gen(function* () {
        yield* click(app, "push-banana")
        yield* click(app, "copy")
        yield* click(app, "push-cherry")
        expect(shown(app)).toEqual(["Apple", "Banana", "Cherry"])
        if (submits) {
          expect(submitted(app)).toEqual(["apple", "banana", "cherry"])
        }
      })
    ))
})

describe.each(components.filter((component) => component.shownReversed))(
  "$name",
  ({ render, shown, shownReversed }) => {
    it("follows its list reordered", () =>
      mounted(app(render, ["apple", "banana", "cherry"]), (app) =>
        Effect.gen(function* () {
          yield* click(app, "reverse")
          expect(shown(app)).toEqual(shownReversed)
          expect(submitted(app)).toEqual(["cherry", "banana", "apple"])
        })
      ))
  }
)
