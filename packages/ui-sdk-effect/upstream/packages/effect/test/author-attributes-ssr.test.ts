// A name or typing hint passed to a part replaces the part's own,
// and the attributes its behavior reads stay the part's.
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { expect, test } from "vitest"
import { Calendar } from "../src/calendar"
import { Combobox } from "../src/combobox"
import { Field } from "../src/field"
import { contents } from "../src/primitive"
import { renderToString } from "./helpers"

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

test("a calendar's Previous takes the label passed to it, and Next keeps its own", async () => {
  const html = await renderToString(
    page((h) =>
      Calendar(h, {
        props: { defaultMonth: "2026-10" },
        view: (calendar) =>
          calendar
            .root(h.div)
            .children(
              calendar.previous(h.button).attr("aria-label", "Mois précédent"),
              calendar.next(h.button).attr("data-slot", "next")
            ),
      })
    )
  )
  expect(
    attribute(html, '<button[^>]*data-slot="calendar-previous"', "aria-label")
  ).toBe("Mois précédent")
  expect(
    attribute(html, '<button[^>]*data-slot="calendar-next"', "aria-label")
  ).toBe("Next month")
})

test("a combobox input takes the autocomplete and label passed to it, and keeps its role", async () => {
  const html = await renderToString(
    page((h) =>
      Combobox(h, {
        view: (combobox) =>
          combobox.root(h.div).children(
            combobox.label(h.label).children("Email"),
            combobox.input(h.input).attrs({
              autocomplete: "email",
              "aria-label": "Work email",
              role: "textbox",
            })
          ),
      })
    )
  )
  expect(attribute(html, "<input", "autocomplete")).toBe("email")
  expect(attribute(html, "<input", "aria-label")).toBe("Work email")
  expect(attribute(html, "<input", "role")).toBe("combobox")
})

test("a combobox input inside a labelled field keeps the label reference passed to it", async () => {
  const html = await renderToString(
    page((h) =>
      Field(h, {
        view: (field) =>
          field.root(h.div).children(
            field.label(h.label).children("Fruit"),
            Combobox(h, {
              view: (combobox) =>
                contents(h).children(
                  combobox.label(h.label).children("Pick one"),
                  combobox
                    .input(field.control(h.input))
                    .attr("aria-labelledby", "mine")
                ),
            })
          ),
      })
    )
  )
  expect(attribute(html, "<input", "aria-labelledby")).toBe("mine")
})
