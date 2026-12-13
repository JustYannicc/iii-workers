import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Tree } from "../src/tree"
import { mounted, tick } from "./helpers"

// Each part names its item by `value`, and an item says it's a branch, which
// the other adapters read from the item and the group around them.
const Docs = Html.component({
  name: "Docs",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Tree(h, {
      props: { defaultExpanded: ["guides", "api"] },
      view: (tree) =>
        tree
          .root(h.div)
          .attr("aria-label", "Docs")
          .children(
            tree
              .item(h.div.key("guides"), { value: "guides", branch: true })
              .children(
                tree
                  .label(h.span, { value: "guides" })
                  .children(
                    tree.indicator(h.span, { value: "guides" }),
                    "guides"
                  ),
                tree.group(h.div, { value: "guides" }).children(
                  tree
                    .item(h.div.key("guides/start"), {
                      value: "guides/start",
                      parent: "guides",
                    })
                    .children(
                      tree
                        .label(h.span, { value: "guides/start" })
                        .children(
                          tree.indicator(h.span, { value: "guides/start" }),
                          "start.md"
                        )
                    )
                )
              ),
            tree
              .item(h.div.key("api"), { value: "api", branch: true })
              .children(
                tree.group(h.div, { value: "api" }),
                tree
                  .label(h.span, { value: "api" })
                  .children(tree.indicator(h.span, { value: "api" }), "api")
              )
          ),
    }),
})

it("a group makes its item's label and indicator a branch's, wherever it renders", () =>
  mounted(Docs, (app) =>
    Effect.gen(function* () {
      const [guides, start, api] = app.querySelectorAll(
        '[data-slot="tree-label"]'
      )
      for (const label of [guides!, api!]) {
        for (const part of [label, label.firstElementChild!]) {
          expect(part.hasAttribute("data-branch")).toBe(true)
          expect(part.hasAttribute("data-expanded")).toBe(true)
        }
      }
      for (const part of [start!, start!.firstElementChild!]) {
        expect(part.hasAttribute("data-branch")).toBe(false)
        expect(part.hasAttribute("data-expanded")).toBe(false)
      }
    })
  ))

const Readme = Html.component({
  name: "Readme",
  model: Schema.Boolean,
  message: Schema.TaggedUnion({ Disabled: {} }),
}).make({
  init: () => false,
  update: () => true,
  view: (h, disabled) =>
    h.div(
      h.button
        .class("disable")
        .on("click", () => ({ _tag: "Disabled" as const }))
        .children("Disable"),
      Tree(h, {
        view: (tree) =>
          tree
            .root(h.div)
            .attr("aria-label", "Docs")
            .children(
              tree
                .item(h.div, { value: "readme", disabled })
                .children(
                  tree.label(h.span, { value: "readme" }).children("README.md")
                )
            ),
      })
    ),
})

it("an item's label follows its disabled prop", () =>
  mounted(Readme, (app) =>
    Effect.gen(function* () {
      const label = app.querySelector('[data-slot="tree-label"]')!
      expect(label.hasAttribute("data-disabled")).toBe(false)
      app.querySelector<HTMLElement>(".disable")!.click()
      yield* tick
      expect(label.hasAttribute("data-disabled")).toBe(true)
    })
  ))
