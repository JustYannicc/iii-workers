import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Autocomplete } from "../src/autocomplete"
import { Combobox } from "../src/combobox"
import { Command } from "../src/command"
import { Listbox } from "../src/listbox"
import { Menu } from "../src/menu"
import { contents } from "../src/primitive"
import { Select } from "../src/select"
import { Tree } from "../src/tree"
import { mounted, tick } from "./helpers"

Element.prototype.scrollIntoView ??= () => {}

type Row = {
  value: string
  label: string
  disabled?: boolean
  children?: Row[]
}
type H = Html.H<typeof Message.Type>

const Message = UiSchema.TaggedEnum({ Next: {} })

// An app that renders `view` with the first of `lists`, and the next one
// each time its `.next` button is pressed: the items changing in the Model.
const app = (
  lists: Row[][],
  view: (h: H, items: Row[]) => View.Content<typeof Message.Type, any>
) =>
  Html.component({
    name: "App",
    model: Schema.Number,
    message: Message,
  }).make({
    init: () => 0,
    update: ($) => $.set($.model + 1),
    view: (h, step) =>
      h.div.children(
        h.button.class("next").on("click", () => Message.Next()),
        view(h, lists[step]!)
      ),
  })

const next = (root: HTMLElement) =>
  Effect.gen(function* () {
    root.querySelector<HTMLElement>(".next")!.click()
    yield* tick
  })

const rowNamed = (role: string, name: string) =>
  [...document.querySelectorAll(`[role="${role}"]`)].find(
    (row) => row.textContent === name
  )

// One part per row, keyed by value, labelled with the row's label.
const rows = <P extends { item: Function }>(
  h: H,
  parts: P,
  items: Row[],
  slot: "item" = "item"
) =>
  items.map(({ value, label, disabled }) =>
    (parts[slot] as (el: unknown, props: object) => View.Content<never, any>)(
      h.div.key(value),
      { value, label, disabled }
    ).children(label)
  )

const listbox = (h: H, items: Row[], onValue?: (value: unknown) => void) =>
  Listbox(h, {
    props: { items, onValueChange: onValue },
    view: (l) =>
      l
        .root(h.div)
        .attr("aria-label", "Letters")
        .children(...rows(h, l, items)),
  })

const treeRows = (
  h: H,
  tree: Parameters<NonNullable<Parameters<typeof Tree>[1]["view"]>>[0],
  items: Row[],
  parent: string | null = null
): View.Children<typeof Message.Type> =>
  items.map(({ value, label, disabled, children }) =>
    tree
      .item(h.div.key(value), {
        value,
        parent,
        branch: children ? true : undefined,
        disabled,
      })
      .children(
        tree.label(h.span, { value }).children(label),
        children && tree.present("group", { value })
          ? tree
              .group(h.div, { value })
              .children(...treeRows(h, tree, children, value))
          : null
      )
  )

const tree = (h: H, items: Row[], defaultExpanded?: string[]) =>
  Tree(h, {
    props: { items, defaultExpanded },
    view: (t) =>
      t
        .root(h.div)
        .attr("aria-label", "Letters")
        .children(...treeRows(h, t, items)),
  })

const cases: [
  string,
  string,
  (h: H, items: Row[]) => View.Content<any, any>,
][] = [
  ["a data listbox", "option", (h, items) => listbox(h, items)],
  [
    "a data select",
    "option",
    (h, items) =>
      Select(h, {
        props: { items, defaultOpen: true },
        view: (s) =>
          contents(h).children(
            s.trigger(h.button).children(s.value(h.span)),
            s.present("content")
              ? s.content(h.div).children(...rows(h, s, items))
              : null
          ),
      }),
  ],
  [
    "a data combobox",
    "option",
    (h, items) =>
      Combobox(h, {
        props: { items, defaultOpen: true },
        view: (c) =>
          contents(h).children(
            c.input(h.input).attr("aria-label", "Letter"),
            c.present("content")
              ? c
                  .content(h.div)
                  .children(c.list(h.div).children(...rows(h, c, items)))
              : null
          ),
      }),
  ],
  [
    "a data autocomplete",
    "option",
    (h, items) =>
      Autocomplete(h, {
        props: { items, defaultOpen: true },
        view: (a) =>
          contents(h).children(
            a.input(h.input).attr("aria-label", "Letter"),
            a.present("content")
              ? a
                  .content(h.div)
                  .children(a.list(h.div).children(...rows(h, a, items)))
              : null
          ),
      }),
  ],
  [
    "a data command",
    "option",
    (h, items) =>
      Command(h, {
        props: { items },
        view: (c) =>
          c
            .root(h.div)
            .children(
              c.input(h.input).attr("aria-label", "Search"),
              c.list(h.div).children(...rows(h, c, items))
            ),
      }),
  ],
  [
    "a data menu",
    "menuitem",
    (h, items) =>
      Menu(h, {
        props: { items, defaultOpen: true },
        view: (m) =>
          contents(h).children(
            m.trigger(h.button).children("Actions"),
            m.present("content")
              ? m.content(h.div).children(...rows(h, m, items))
              : null
          ),
      }),
  ],
  ["a data tree", "treeitem", (h, items) => tree(h, items)],
]

const first: Row[] = [
  { value: "a", label: "Alpha", disabled: false },
  { value: "b", label: "Beta" },
]
const changed: Row[] = [
  { value: "a", label: "Changed", disabled: true },
  { value: "b", label: "Beta" },
]

// The same row stays, with the new label and disabled state.
const sameRow = (role: string) => (root: HTMLElement) =>
  Effect.gen(function* () {
    const row = rowNamed(role, "Alpha")
    expect(row).toBeDefined()
    yield* next(root)
    expect(rowNamed(role, "Changed")).toBe(row)
    expect(row!.getAttribute("aria-disabled")).toBe("true")
  })

describe("a data list whose item changes", () => {
  for (const [name, role, list] of cases) {
    test(`${name} updates the same row's label and disabled state`, () =>
      mounted(app([first, changed], list), sameRow(role)))
  }
})

// What a keyboard or a press does with a data list must match what its rows
// show, so a change reaches the instance too, not only the rows.
describe("a data list changed in the Model", () => {
  const press = (key: string) =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true })
    )
  const focused = () => document.activeElement?.textContent

  test("a listbox won't select an item disabled later", () => {
    const picked: unknown[] = []
    const App = app(
      [
        [
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta", disabled: false },
          { value: "c", label: "Gamma" },
        ],
        [
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta", disabled: true },
          { value: "c", label: "Gamma" },
        ],
      ],
      (h, items) => listbox(h, items, (value) => picked.push(value))
    )
    return mounted(App, (root) =>
      Effect.gen(function* () {
        yield* next(root)
        ;(rowNamed("option", "Beta") as HTMLElement).click()
        yield* tick
        expect(picked).toEqual([])
      })
    )
  })

  test("a listbox's End reaches an item pushed later", () =>
    mounted(
      app(
        [
          [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ],
          [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
            { value: "c", label: "Gamma" },
          ],
        ],
        (h, items) => listbox(h, items)
      ),
      (root) =>
        Effect.gen(function* () {
          yield* next(root)
          ;(rowNamed("option", "Alpha") as HTMLElement).focus()
          press("End")
          yield* tick
          expect(focused()).toBe("Gamma")
        })
    ))

  test("a listbox's typeahead finds a label changed later", () =>
    mounted(
      app(
        [
          [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ],
          [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Zulu" },
          ],
        ],
        (h, items) => listbox(h, items)
      ),
      (root) =>
        Effect.gen(function* () {
          yield* next(root)
          ;(rowNamed("option", "Alpha") as HTMLElement).focus()
          press("z")
          yield* tick
          expect(focused()).toBe("Zulu")
        })
    ))

  test("a listbox keeps its rows and focus through a change", () =>
    mounted(
      app(
        [
          [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ],
          [
            { value: "a", label: "Changed" },
            { value: "b", label: "Beta" },
            { value: "c", label: "Gamma" },
          ],
        ],
        (h, items) => listbox(h, items)
      ),
      (root) =>
        Effect.gen(function* () {
          const row = rowNamed("option", "Beta") as HTMLElement
          row.focus()
          yield* next(root)
          expect(rowNamed("option", "Beta")).toBe(row)
          expect(document.activeElement).toBe(row)
        })
    ))

  test("a select's value shows a label changed later", () =>
    mounted(
      app(
        [[{ value: "a", label: "Alpha" }], [{ value: "a", label: "Changed" }]],
        (h, items) =>
          Select(h, {
            props: { items, value: "a" },
            view: (s) =>
              s
                .trigger(h.button)
                .children(s.value(h.span).children(s.stateOf("value").label)),
          })
      ),
      (root) =>
        Effect.gen(function* () {
          yield* next(root)
          expect(
            document.querySelector('[data-slot="select-value"]')!.textContent
          ).toBe("Changed")
        })
    ))

  test("a combobox filters an item pushed later", () =>
    mounted(
      app(
        [
          [{ value: "a", label: "Alpha" }],
          [
            { value: "a", label: "Alpha" },
            { value: "g", label: "Gamma" },
          ],
        ],
        (h, items) =>
          Combobox(h, {
            props: { items, defaultOpen: true },
            view: (c) =>
              contents(h).children(
                c.input(h.input).attr("aria-label", "Letter"),
                c.present("content")
                  ? c
                      .content(h.div)
                      .children(
                        c
                          .list(h.div)
                          .children(
                            ...rows(h, c, c.stateOf("list").items as Row[])
                          )
                      )
                  : null
              ),
          })
      ),
      (root) =>
        Effect.gen(function* () {
          const input =
            document.querySelector<HTMLInputElement>('[role="combobox"]')!
          input.value = "Gam"
          input.dispatchEvent(new InputEvent("input", { bubbles: true }))
          yield* tick
          yield* next(root)
          expect(
            [...document.querySelectorAll('[role="option"]')].map(
              (row) => row.textContent
            )
          ).toEqual(["Gamma"])
        })
    ))

  test("a tree's arrow keys reach a child pushed later", () =>
    mounted(
      app(
        [
          [
            {
              value: "a",
              label: "Alpha",
              children: [{ value: "a1", label: "One" }],
            },
          ],
          [
            {
              value: "a",
              label: "Alpha",
              children: [
                { value: "a1", label: "One" },
                { value: "a2", label: "Two" },
              ],
            },
          ],
        ],
        (h, items) => tree(h, items, ["a"])
      ),
      (root) =>
        Effect.gen(function* () {
          yield* next(root)
          const label = (row: Element | null) =>
            row?.querySelector('[data-slot="tree-label"]')?.textContent
          const one = [
            ...document.querySelectorAll<HTMLElement>('[role="treeitem"]'),
          ].find((row) => label(row) === "One")!
          one.focus()
          press("ArrowDown")
          yield* tick
          expect(label(document.activeElement)).toBe("Two")
        })
    ))

  test("a closed data menu renders its items only while open and disposes them on close", () => {
    const items = [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]
    return mounted(
      app([items], (h) =>
        Menu(h, {
          props: { items },
          view: (m) =>
            contents(h).children(
              m.trigger(h.button.class("trigger")).children("Open"),
              m.present("content")
                ? m.content(h.div).children(...rows(h, m, items))
                : null
            ),
        })
      ),
      () =>
        Effect.gen(function* () {
          expect(document.querySelector('[role="menuitem"]')).toBeNull()
          const trigger = document.querySelector<HTMLElement>(".trigger")!
          trigger.click()
          yield* tick
          const opened = rowNamed("menuitem", "Alpha")
          expect(opened).toBeDefined()
          trigger.click()
          yield* tick
          expect(document.querySelector('[role="menuitem"]')).toBeNull()
          trigger.click()
          yield* tick
          const again = rowNamed("menuitem", "Alpha")
          expect(again).toBeDefined()
          expect(again).not.toBe(opened)
        })
    )
  })
})
