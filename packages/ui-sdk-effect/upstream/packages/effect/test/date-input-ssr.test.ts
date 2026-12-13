import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { expect, test } from "vitest"
import { DateInput, type DateInputOptions } from "../src/date-input"
import { TimeInput, type TimeInputOptions } from "../src/time-input"
import { renderToString } from "./helpers"

type Parts = Parameters<NonNullable<Parameters<typeof DateInput>[1]["view"]>>[0]

// Each segment typed in as an input, the text between as a span, then the
// hidden input.
const segments = (h: Html.H<never>, input: Parts) =>
  input.root(h.div).children(
    ...input.stateOf("root").segments.map((segment) =>
      segment.editable
        ? input.segment(h.input.key(segment.key), {
            segment,
            id: segment.key,
          })
        : input
            .segment(h.span.key(segment.key), { segment, id: segment.key })
            .children(segment.text)
    ),
    input.hiddenInput(h.input)
  )

const example = (view: (h: Html.H<never>) => ReturnType<typeof DateInput>) =>
  Html.component({
    name: "Example",
    model: Schema.Null,
    message: Schema.Never,
  }).make({ init: () => null, update: ($) => $.model, view })

const date = (props: DateInputOptions) =>
  example((h) => DateInput(h, { props, view: (input) => segments(h, input) }))

const time = (props: TimeInputOptions) =>
  example((h) =>
    TimeInput(h, {
      props,
      // Time Input's slots and state are Date Input's.
      view: (input) => segments(h, input as unknown as Parts),
    })
  )

test("the server renders each segment as an input with its value, and the hidden input", async () => {
  const html = await renderToString(
    date({ defaultValue: "2026-11-02", name: "start", locale: "en-US" })
  )
  expect(html).toContain('role="group"')
  expect(html.match(/role="spinbutton"/g)).toHaveLength(3)
  expect(html).toMatch(/value="11"/)
  expect(html).toMatch(/<input[^>]*name="start"[^>]*value="2026-11-02"/)
})

test("the server renders a time's day period", async () => {
  const html = await renderToString(
    time({ defaultValue: "14:30", locale: "en-US" })
  )
  expect(html).toMatch(/value="PM"/)
})
