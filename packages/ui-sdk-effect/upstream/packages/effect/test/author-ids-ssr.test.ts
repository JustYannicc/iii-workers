// In server HTML, the parts rendered after a part given an id point at that id.
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { expect, test } from "vitest"
import { Dialog } from "../src/dialog"
import { Field } from "../src/field"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { Tabs } from "../src/tabs"
import { renderToString } from "./helpers"

// The value of `name` on the first element whose opening tag starts with `opening`.
function attribute(html: string, opening: string, name: string) {
  const tag = html.match(new RegExp(`${opening}[^>]*>`))?.[0] ?? ""
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
}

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

test("a panel is labelled by the id passed to its tab", async () => {
  const html = await renderToString(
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
    )
  )
  expect(attribute(html, '<[^>]*role="tab"', "id")).toBe("account")
  expect(attribute(html, '<[^>]*role="tabpanel"', "aria-labelledby")).toBe(
    "account"
  )
})

test("a dialog's trigger keeps the id passed to it, and the dialog's references still resolve", async () => {
  const html = await renderToString(
    page((h) =>
      Dialog(h, {
        props: { defaultOpen: true, modal: false },
        view: (dialog) =>
          contents(h).children(
            dialog.trigger(h.button).attr("id", "mine").children("Edit"),
            dialog.present("content")
              ? dialog
                  .content(h.div)
                  .children(dialog.title(h.h2).children("Profile"))
              : null
          ),
      })
    )
  )
  const content = attribute(html, '<[^>]*role="dialog"', "id")
  expect(attribute(html, '<[^>]*aria-controls="', "id")).toBe("mine")
  expect(attribute(html, '<[^>]*id="mine"', "aria-controls")).toBe(content)
  expect(attribute(html, "<h2", "id")).toBe(
    attribute(html, '<[^>]*role="dialog"', "aria-labelledby")
  )
})

test("a popover's content is labelled by the id passed to its trigger", async () => {
  const html = await renderToString(
    page((h) =>
      Popover(h, {
        props: { defaultOpen: true },
        view: (popover) =>
          contents(h).children(
            popover.trigger(h.button).attr("id", "mine").children("Open"),
            popover.present("content")
              ? popover.content(h.div).children("Body")
              : null
          ),
      })
    )
  )
  expect(attribute(html, '<[^>]*role="dialog"', "aria-labelledby")).toBe("mine")
})

test("a control is labelled by the id passed to its label", async () => {
  const html = await renderToString(
    page((h) =>
      Field(h, {
        view: (field) =>
          field
            .root(h.div)
            .children(
              field.label(h.label).attr("id", "email-label").children("Email"),
              field.control(h.input)
            ),
      })
    )
  )
  expect(attribute(html, "<input", "aria-labelledby")).toBe("email-label")
})

test("a control is described by the id passed to a description before it", async () => {
  const html = await renderToString(
    page((h) =>
      Field(h, {
        view: (field) =>
          field
            .root(h.div)
            .children(
              field.label(h.label).children("Email"),
              field
                .description(h.p)
                .attr("id", "email-hint")
                .children("Work address."),
              field.control(h.input)
            ),
      })
    )
  )
  expect(attribute(html, "<input", "aria-describedby")).toBe("email-hint")
})

test("a label after its control points at the id passed to the control", async () => {
  const html = await renderToString(
    page((h) =>
      Field(h, {
        view: (field) =>
          field
            .root(h.div)
            .children(
              field.control(h.input).attrs({ id: "email", type: "checkbox" }),
              field.label(h.label).children("Email me")
            ),
      })
    )
  )
  expect(attribute(html, "<label", "for")).toBe("email")
})
