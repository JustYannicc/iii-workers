// A root given `items` renders the list the view composes from them: on the
// server an open one renders one list, the one hydration expects.
import type { Component, View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { afterEach, expect, it, vi } from "vitest"
import { Autocomplete } from "../src/autocomplete"
import { Combobox } from "../src/combobox"
import { Command } from "../src/command"
import { Menu } from "../src/menu"
import { contents } from "../src/primitive"
import { Select } from "../src/select"
import { renderToString } from "./helpers"

const items = ["Apple", "Banana"]

const example = (view: (h: Html.H<never>) => View.Child<never, never>) =>
  Html.component({
    name: "Example",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view,
  })

const open: [name: string, slot: string, component: Component.Any][] = [
  [
    "select",
    "select-content",
    example((h) =>
      Select(h, {
        props: { items, defaultOpen: true },
        view: (select) =>
          contents(h).children(
            select
              .trigger(h.button)
              .attr("aria-label", "Fruit")
              .children(
                select.value(h.span).children(select.stateOf("value").label)
              ),
            select.present("content")
              ? select
                  .content(h.div)
                  .children(
                    ...items.map((value) =>
                      select
                        .item(h.div.key(value), { value, label: value })
                        .children(value)
                    )
                  )
              : null
          ),
      })
    ),
  ],
  [
    "combobox",
    "combobox-content",
    example((h) =>
      Combobox(h, {
        props: { items, defaultOpen: true },
        view: (combobox) =>
          contents(h).children(
            combobox.input(h.input).attr("aria-label", "Fruit"),
            combobox.present("content")
              ? combobox
                  .content(h.div)
                  .children(
                    combobox
                      .list(h.div)
                      .children(
                        ...items.map((value) =>
                          combobox
                            .item(h.div.key(value), { value, label: value })
                            .children(value)
                        )
                      )
                  )
              : null
          ),
      })
    ),
  ],
  [
    "autocomplete",
    "autocomplete-content",
    example((h) =>
      Autocomplete(h, {
        props: { items, defaultOpen: true },
        view: (autocomplete) =>
          contents(h).children(
            autocomplete.input(h.input).attr("aria-label", "Fruit"),
            autocomplete.present("content")
              ? autocomplete
                  .content(h.div)
                  .children(
                    autocomplete
                      .list(h.div)
                      .children(
                        ...items.map((value) =>
                          autocomplete
                            .item(h.div.key(value), { value, label: value })
                            .children(value)
                        )
                      )
                  )
              : null
          ),
      })
    ),
  ],
  [
    "menu",
    "menu-content",
    example((h) =>
      Menu(h, {
        props: { items: [{ value: "edit", label: "Edit" }], defaultOpen: true },
        view: (menu) =>
          contents(h).children(
            menu.trigger(h.button).children("Actions"),
            menu.present("content")
              ? menu
                  .content(h.div)
                  .children(
                    menu.item(h.div, { value: "edit" }).children("Edit")
                  )
              : null
          ),
      })
    ),
  ],
  [
    "command",
    "command-list",
    example((h) =>
      Command(h, {
        props: { items },
        view: (command) =>
          command.root(h.div).children(
            command.input(h.input).attr("aria-label", "Fruit"),
            command.list(h.div).children(
              ...items.map((value) =>
                command
                  .item(h.div.key(value), {
                    id: value,
                    value,
                    label: value,
                  })
                  .children(value)
              )
            )
          ),
      })
    ),
  ],
]

afterEach(() => vi.restoreAllMocks())

it.each(open)(
  "an open %s with items and its own content renders one list on the server",
  async (_name, slot, component) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const html = await renderToString(component)
    expect(html.split(`data-slot="${slot}"`)).toHaveLength(2)
    expect(warn).not.toHaveBeenCalled()
  }
)
