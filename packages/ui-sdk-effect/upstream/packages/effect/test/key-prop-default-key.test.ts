// @vitest-environment happy-dom
import { definePrimitive } from "@ui-sdk/core"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { createParts } from "../src/create-parts"
import { mounted } from "./helpers"

const list = definePrimitive({
  name: "list",
  state: () => ({}),
  api: () => ({}),
  slots: (slot) => ({
    root: slot({ attrs: () => ({ role: "list" }) }),
    item: slot<{ value: unknown }>({
      props: { value: "key" },
      attrs: () => ({ role: "listitem" }),
    }),
  }),
})

const List = createParts(list, { root: "ul", item: "li" })

const Page = Html.component({
  name: "Page",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    List(h, {
      view: (parts) =>
        parts
          .root(h.ul)
          .children(
            parts.item(h.li, { value: { id: 1 } }).children("one"),
            parts.item(h.li, { value: "two" }).children("two")
          ),
    }),
})

it('a slot prop of kind "key" keys its part without the api giving keyOf', () =>
  mounted(Page, (app) =>
    Effect.sync(() => {
      expect(app.querySelectorAll("[role=listitem]")).toHaveLength(2)
    })
  ))
