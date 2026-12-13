import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { DateInput } from "../src/date-input"
import { Field } from "../src/field"
import { TimeInput } from "../src/time-input"
import { mounted, tick } from "./helpers"

type Parts = Parameters<NonNullable<Parameters<typeof DateInput>[1]["view"]>>[0]
type Msg = typeof Message.Type

const Message = UiSchema.TaggedEnum({
  Changed: { value: Schema.NullOr(Schema.String) },
})

// Each segment typed in as an input, the text between as a span, then the
// hidden input.
const segments = (h: Html.H<Msg>, input: Parts) =>
  input
    .root(h.div)
    .children(
      ...input
        .stateOf("root")
        .segments.map((segment) =>
          segment.editable
            ? input
                .segment(h.input.key(segment.key), { segment, id: segment.key })
                .class(`segment-${segment.type}`)
            : input
                .segment(h.span.key(segment.key), { segment, id: segment.key })
                .class(`segment-${segment.type}`)
                .children(segment.text)
        ),
      input.hiddenInput(h.input)
    )

const segment = (root: HTMLElement, type: string) =>
  root.querySelector<HTMLInputElement>(`input[data-type="${type}"]`)!

const type = (text: string) =>
  Effect.gen(function* () {
    for (const char of text) {
      document.activeElement!.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data: char,
          bubbles: true,
          cancelable: true,
        })
      )
      yield* tick
    }
  })

test("typing a date fills the segments and reports the ISO value once", () => {
  const changes: Array<string | null> = []
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      DateInput(h, {
        props: { locale: "en-US" },
        onEmit: (event) => {
          if (event._tag === "ValueChange") {
            changes.push(event.args[0])
          }
          return undefined
        },
        view: (input) => segments(h, input),
      }),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      const month = segment(root, "month")
      month.focus()
      yield* type("11042026")
      expect(changes).toEqual(["2026-11-04"])
      expect([
        segment(root, "month").value,
        segment(root, "day").value,
        segment(root, "year").value,
      ]).toEqual(["11", "04", "2026"])
      expect(segment(root, "month")).toBe(month)
      expect(
        root.querySelector<HTMLInputElement>('input[type="hidden"]')!.value
      ).toBe("2026-11-04")
    })
  )
})

test("a controlled value follows its owner", () => {
  const App = Html.component({
    name: "App",
    model: Schema.NullOr(Schema.String),
    message: Message,
  }).make({
    init: () => "09:30",
    update: ($, message) =>
      Message.match(message, { Changed: ({ value }) => $.set(value) }),
    view: (h, value) =>
      h.div.children(
        TimeInput(h, {
          props: { value, hourCycle: 24, locale: "en-US" },
          onEmit: (event) =>
            event._tag === "ValueChange"
              ? Message.Changed({ value: event.args[0] })
              : undefined,
          // Time Input's slots and state are Date Input's.
          view: (input) => segments(h, input as unknown as Parts),
        }),
        h.output(value ?? "")
      ),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      segment(root, "minute").focus()
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowUp",
          bubbles: true,
          cancelable: true,
        })
      )
      yield* tick
      expect(root.querySelector("output")!.textContent).toBe("09:31")
      expect(segment(root, "minute").value).toBe("31")
    })
  )
})

test("a field's label names the group and focuses its first segment", () => {
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Field(h, {
        view: (field) =>
          field.root(h.div).children(
            field.label(h.label).children("Start date"),
            DateInput(h, {
              props: { locale: "en-US" },
              view: (input) => segments(h, input),
            })
          ),
      }),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      const group = root.querySelector('[role="group"]')!
      const label = root.querySelector("label")!
      expect(group.getAttribute("aria-labelledby")).toContain(label.id)
      label.click()
      yield* tick
      expect(document.activeElement).toBe(segment(root, "month"))
    })
  )
})

test("the view renders the segments itself", () => {
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      DateInput(h, {
        props: { defaultValue: "2026-11-02", locale: "en-US" },
        view: (input) => segments(h, input),
      }),
  })
  return mounted(App, (root) =>
    Effect.sync(() => {
      expect(root.querySelector(".segment-month")).toBe(segment(root, "month"))
      expect(root.querySelector(".segment-literal")!.textContent).toBe("/")
    })
  )
})
