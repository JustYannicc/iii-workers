import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { expect, it } from "vitest"
import { Tabs } from "../src/tabs"
import { renderToString } from "./helpers"

const Example = Html.component({
  name: "Example",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Tabs(h, {
      props: { defaultValue: "one" },
      view: (tabs) =>
        tabs
          .root(h.div)
          .children(
            tabs
              .list(h.div)
              .children(
                tabs.tab(h.button, { value: "one" }).children("One"),
                tabs.tab(h.button, { value: "two" }).children("Two")
              ),
            tabs.panel(h.div, { value: "one" }).children("First")
          ),
    }),
})

it("renders the selected tab and its panel on the server", async () => {
  const html = await renderToString(Example)
  expect(html).toContain('role="tablist"')
  expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>One/)
  expect(html).toContain("First")
})
