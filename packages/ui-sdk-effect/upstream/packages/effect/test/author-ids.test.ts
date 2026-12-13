// An id passed to a part is its element's, and every reference to the part points at it.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Dialog } from "../src/dialog"
import { contents } from "../src/primitive"
import { Tabs } from "../src/tabs"
import { Toolbar } from "../src/toolbar"
import { mounted, tick } from "./helpers"

HTMLElement.prototype.showPopover ??= function () {}
HTMLElement.prototype.hidePopover ??= function () {}

const page = (view: (h: Html.H<never>) => unknown) =>
  Html.component({
    name: "Page",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: view as never,
  })

test("a dialog's parts keep the ids passed to them, and the dialog points at them", () =>
  mounted(
    page((h) =>
      Dialog(h, {
        props: { defaultOpen: true, modal: false },
        view: (dialog) =>
          contents(h).children(
            dialog.trigger(h.button).attr("id", "mine").children("Edit"),
            dialog.present("content")
              ? dialog
                  .content(h.div)
                  .attr("id", "sheet")
                  .children(
                    dialog
                      .title(h.h2)
                      .attr("id", "heading")
                      .children("Profile"),
                    dialog
                      .description(h.p)
                      .attr("id", "hint")
                      .children("Change it.")
                  )
              : null
          ),
      })
    ),
    (app) =>
      Effect.sync(() => {
        const trigger = app.querySelector("button")!
        const content = document.querySelector<HTMLElement>('[role="dialog"]')!
        expect(trigger.id).toBe("mine")
        expect(content.id).toBe("sheet")
        expect(document.querySelector("h2")!.id).toBe("heading")
        expect(document.querySelector("p")!.id).toBe("hint")
        expect(trigger.getAttribute("aria-controls")).toBe("sheet")
        expect(content.getAttribute("aria-labelledby")).toBe("heading")
        expect(content.getAttribute("aria-describedby")).toBe("hint")
      })
  ))

test("a tab keeps the id passed to it, and its panel is labelled by it", () =>
  mounted(
    page((h) =>
      Tabs(h, {
        props: { defaultValue: "a" },
        view: (tabs) =>
          tabs.root(h.div).children(
            tabs
              .list(h.div)
              .attr("aria-label", "Settings")
              .children(
                tabs
                  .tab(h.button, { value: "a" })
                  .attr("id", "account")
                  .children("Account")
              ),
            tabs.panel(h.div, { value: "a" }).children("A")
          ),
      })
    ),
    (app) =>
      Effect.sync(() => {
        const tab = app.querySelector<HTMLElement>('[role="tab"]')!
        const panel = app.querySelector<HTMLElement>('[role="tabpanel"]')!
        expect(tab.id).toBe("account")
        expect(panel.getAttribute("aria-labelledby")).toBe("account")
        expect(tab.getAttribute("aria-controls")).toBe(panel.id)
      })
  ))

const Renamed = Html.component({
  name: "Renamed",
  model: Schema.String,
  message: Schema.TaggedUnion({ Renamed: {} }),
}).make({
  init: () => "first",
  update: ($) => $.set("second"),
  view: (h, id) =>
    h.div.children(
      h.button
        .class("rename")
        .on("click", () => ({ _tag: "Renamed" as const }))
        .children("Rename"),
      Tabs(h, {
        props: { defaultValue: "a" },
        view: (tabs) =>
          tabs.root(h.div).children(
            tabs
              .list(h.div)
              .attr("aria-label", "Settings")
              .children(
                tabs
                  .tab(h.button, { value: "a" })
                  .attr("id", id)
                  .children("Account")
              ),
            tabs.panel(h.div, { value: "a" }).children("A")
          ),
      })
    ),
})

test("a tab's panel follows the id passed to the tab as it changes", () =>
  mounted(Renamed, (app) =>
    Effect.gen(function* () {
      app.querySelector<HTMLElement>(".rename")!.click()
      yield* tick
      expect(app.querySelector('[role="tab"]')!.id).toBe("second")
      expect(
        app.querySelector('[role="tabpanel"]')!.getAttribute("aria-labelledby")
      ).toBe("second")
    })
  ))

// The part's key and the element's id are given apart, as the same id.
test("a part whose key is its id keeps the id on its element", () =>
  mounted(
    page((h) =>
      Toolbar(h, {
        view: (toolbar) =>
          toolbar
            .root(h.div)
            .attr("aria-label", "Formatting")
            .children(
              toolbar
                .link(h.a, { id: "docs" })
                .attrs({ id: "docs", href: "#docs" })
                .children("Docs")
            ),
      })
    ),
    (app) =>
      Effect.sync(() => {
        expect(app.querySelector("a")!.id).toBe("docs")
      })
  ))
