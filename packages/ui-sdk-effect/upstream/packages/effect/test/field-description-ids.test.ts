import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Field } from "../src/field"
import { Input } from "../src/input"
import { mounted, tick } from "./helpers"

const app = (values: [string | undefined, string | undefined]) =>
  Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Field(h, {
        view: (field) =>
          field.root(h.div).children(
            field
              .description(h.p.key("first"), { value: values[0] })
              .children("First"),
            Input(h, {
              key: "input",
              view: (input) => input.root(field.control(h.input)),
            }),
            field
              .description(h.p.key("second"), { value: values[1] })
              .children("Second")
          ),
      }),
  })

const described = (el: HTMLElement) =>
  el
    .querySelector("input")!
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)

// The other adapters make each description a value of its own; this one
// shares one part between descriptions given none.
test("each description gets an id of its own, and the control names them all", () =>
  mounted(app([undefined, undefined]), (el) =>
    Effect.gen(function* () {
      yield* tick
      expect(described(el)).toEqual(["First", "Second"])
    })
  ))

test("descriptions with values of their own each get an id, and the control names them all", () =>
  mounted(app(["first", "second"]), (el) =>
    Effect.gen(function* () {
      yield* tick
      expect(described(el)).toEqual(["First", "Second"])
    })
  ))
