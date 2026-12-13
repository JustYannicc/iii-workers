// @vitest-environment happy-dom
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Field } from "../src/field"
import { Input } from "../src/input"
import { PasswordInput } from "../src/password-input"
import { mounted } from "./helpers"

// A Field's control part shares the element, and its attributes change once
// the field binds. The text field keeps the value it starts from.
const App = Html.component({ name: "App", model: Schema.Null }).make({
  init: () => null,
  view: (h) =>
    h.div.children(
      Field(h, {
        key: "website",
        props: { name: "website" },
        view: (field) =>
          field.root(h.div).children(
            field.label(h.label).children("Website"),
            Input(h, {
              props: { defaultValue: "hollisgrant.com" },
              view: (input) => input.root(field.control(h.input)),
            }),
            field.description(h.p).children("Shown on your profile.")
          ),
      }),
      Field(h, {
        key: "password",
        props: { name: "password" },
        view: (field) =>
          field.root(h.div).children(
            field.label(h.label).children("Password"),
            PasswordInput(h, {
              props: { defaultValue: "maple-orbit-42" },
              view: (password) =>
                password.root(h.div).children(password.control(h.input)),
            })
          ),
      })
    ),
})

it("a text field in a Field shows its default value", () =>
  mounted(App, (app) =>
    Effect.sync(() => {
      const [website, password] = app.querySelectorAll("input")
      expect(website!.value).toBe("hollisgrant.com")
      expect(password!.value).toBe("maple-orbit-42")
    })
  ))
