import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import {
  Combobox,
  comboboxChips,
  type ComboboxOptions,
  formInputs,
} from "../src/combobox"
import { contents } from "../src/primitive"
import { renderToString } from "./helpers"

const ComboboxWithChips = Combobox.with(comboboxChips)

// Runs with no DOM: any access to window or document during render throws.
// A match finds the input first and checks its attributes one by one.

const plans = [
  { value: "basic", label: "Basic" },
  { value: "pro", label: "Pro" },
]

const inputs = (html: string) => html.match(/<input[^>]*>/g) ?? []
const field = (html: string) =>
  inputs(html).find((input) => input.includes('role="combobox"'))!

// A combobox with its input, form input and, while open, its plans as items.
const page = (props: ComboboxOptions, indicators = false) =>
  Html.component({
    name: "Page",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      ComboboxWithChips(h, {
        props,
        view: (combobox) =>
          contents(h).children(
            combobox.label(h.label).children("Plan"),
            combobox.input(h.input),
            ...formInputs(h, combobox),
            combobox.present("content")
              ? combobox
                  .content(h.div)
                  .children(
                    combobox
                      .list(h.div)
                      .children(
                        ...plans.map((plan) =>
                          combobox
                            .item(h.div.key(plan.value), { value: plan.value })
                            .children(
                              plan.label,
                              indicators
                                ? combobox.itemIndicator(h.span).children("✓")
                                : null
                            )
                        )
                      )
                  )
              : null
          ),
      }),
  })

describe("server rendering a combobox", () => {
  test("the input holds the value's label", async () => {
    const html = await renderToString(
      page({ items: plans, name: "plan", defaultValue: "pro" })
    )
    expect(typeof window).toBe("undefined")
    expect(field(html)).toContain('value="Pro"')
    expect(field(html)).toContain('aria-autocomplete="list"')
    expect(html).toMatch(/<textarea[^>]*name="plan"[^>]*>pro<\/textarea>/)
    // The list isn't in the page while closed.
    expect(html).not.toContain('role="listbox"')
  })

  test("composed items give the input its label through itemToLabel, since they render only while open", async () => {
    const labels = new Map(plans.map((plan) => [plan.value, plan.label]))
    const html = await renderToString(
      page(
        {
          name: "plan",
          defaultValue: "pro",
          itemToLabel: (value) => labels.get(value as string) ?? String(value),
        },
        true
      )
    )
    expect(field(html)).toContain('value="Pro"')
  })

  test("composed items without itemToLabel show the value until the items mount", async () => {
    const html = await renderToString(
      page({ name: "plan", defaultValue: "pro" })
    )
    expect(field(html)).toContain('value="pro"')
  })

  test("chips render from the value", async () => {
    const Chips = Html.component({
      name: "Chips",
      model: Schema.Null,
      message: Schema.Never,
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        ComboboxWithChips(h, {
          props: {
            items: plans,
            multiple: true,
            defaultValue: ["basic", "pro"],
          },
          view: (combobox) =>
            combobox
              .chips(h.div)
              .children(
                ...(combobox.stateOf("value").value as string[]).map((item) =>
                  combobox
                    .chip(h.span.key(item), { value: item })
                    .children(combobox.stateOf("chip", { value: item }).label)
                ),
                combobox.input(h.input)
              ),
        }),
    })
    const html = await renderToString(Chips)
    expect(html.match(/data-slot="combobox-chip"/g)).toHaveLength(2)
    expect(html).toContain(">Basic<")
  })
})
