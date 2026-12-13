import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Autocomplete } from "../src/autocomplete"
import { contents } from "../src/primitive"
import { renderToString } from "./helpers"

// Runs with no DOM: any access to window or document during render throws.
// Effect UI renders boolean attributes as empty, like `required=""`.

const inputs = (html: string) => html.match(/<input[^>]*>/g) ?? []

const Example = Html.component({
  name: "Example",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Autocomplete(h, {
      props: { name: "fruit", defaultValue: "Mango", required: true },
      view: (autocomplete) =>
        contents(h).children(
          autocomplete.label(h.label).children("Fruit"),
          autocomplete.input(h.input),
          autocomplete.present("content")
            ? autocomplete.content(h.div).children(autocomplete.list(h.div))
            : null
        ),
    }),
})

describe("server rendering an autocomplete", () => {
  test("the field holds the text and submits it under its name, before any script runs", async () => {
    const html = await renderToString(Example)
    expect(typeof window).toBe("undefined")
    const field = inputs(html).find((input) =>
      input.includes('role="combobox"')
    )!
    expect(field).toContain('value="Mango"')
    expect(field).toContain('name="fruit"')
    expect(field).toMatch(/\srequired(="")?[\s>]/)
    expect(html).not.toContain('role="listbox"')
  })
})
