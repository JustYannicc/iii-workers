import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { Field } from "../src/field"
import { Slider } from "../src/slider"
import { renderToString } from "./helpers"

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

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a slider", () => {
  it("a range renders placed thumbs, their inputs and one form value", async () => {
    const html = await renderToString(
      page((h) =>
        Slider(h, {
          props: { name: "price", defaultValue: [20, 80] },
          view: (slider) =>
            slider
              .root(h.div)
              .children(
                slider.value(h.output).children(slider.stateOf("value").text),
                slider
                  .control(h.div)
                  .children(
                    slider
                      .track(h.div)
                      .children(
                        slider.indicator(h.div),
                        ...["Minimum", "Maximum"].map((label, index) =>
                          slider
                            .thumb(h.span.key(label), { index })
                            .children(
                              slider
                                .thumbInput(h.input, { index })
                                .attr("aria-label", label)
                            )
                        )
                      )
                  ),
                slider.input(h.input)
              ),
        })
      )
    )
    expect(typeof window).toBe("undefined")
    expect(html).toContain("inset-inline-start:20%")
    expect(html).toMatch(
      /<input(?=[^>]*type="range")(?=[^>]*aria-label="Minimum")/
    )
    expect(html).toMatch(
      /<input(?=[^>]*type="hidden")(?=[^>]*name="price")(?=[^>]*value="20\/80")/
    )
    expect(html).toContain("20 – 80")
  })

  it("gives each thumb, keyed by its index, an id of its own", async () => {
    const html = await renderToString(
      page((h) =>
        Slider(h, {
          props: { defaultValue: [20, 80] },
          view: (slider) =>
            slider
              .root(h.div)
              .children(
                slider
                  .control(h.div)
                  .children(
                    slider
                      .track(h.div)
                      .children(
                        ...[0, 1].map((index) =>
                          slider
                            .thumb(h.span.key(String(index)), { index })
                            .children(slider.thumbInput(h.input, { index }))
                        )
                      )
                  )
              ),
        })
      )
    )
    const ids = [...html.matchAll(/<input[^>]*\sid="([^"]+)"/g)].map(
      (match) => match[1]
    )
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  it("the thumb's input comes after the thumb's own content", async () => {
    const html = await renderToString(
      page((h) =>
        Slider(h, {
          props: { defaultValue: 40 },
          view: (slider) =>
            slider
              .root(h.div)
              .children(
                slider
                  .control(h.div)
                  .children(
                    slider
                      .track(h.div)
                      .children(
                        slider
                          .thumb(h.span)
                          .children(
                            h.span
                              .class("label")
                              .children(
                                String(slider.stateOf("thumb").thumbValue)
                              ),
                            slider
                              .thumbInput(h.input)
                              .attr("aria-label", "Volume")
                          )
                      )
                  )
              ),
        })
      )
    )
    expect(html).toMatch(
      /<span class="label">40<\/span><input[^>]*type="range"/
    )
  })

  it("a single thumb in a field is the field's control, which carries the field's validity", async () => {
    const html = await renderToString(
      page((h) =>
        Field(h, {
          props: { invalid: true },
          view: (field) =>
            field.root(h.div).children(
              field.label(h.label).children("Volume"),
              Slider(h, {
                props: { name: "volume", defaultValue: 50 },
                view: (slider) =>
                  slider
                    .root(h.div)
                    .children(
                      slider
                        .control(h.div)
                        .children(
                          slider
                            .track(h.div)
                            .children(
                              slider
                                .thumb(h.span)
                                .children(
                                  slider.thumbInput(field.control(h.input))
                                )
                            )
                        ),
                      slider.input(h.input)
                    ),
              })
            ),
        })
      )
    )
    expect(html).toMatch(
      /<input(?=[^>]*type="range")(?=[^>]*aria-invalid="true")/
    )
    expect(html).toMatch(
      /<input(?=[^>]*type="range")(?=[^>]*data-slot="slider-thumb-input")/
    )
  })
})
