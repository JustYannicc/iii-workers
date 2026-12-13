import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Field } from "../src/field"
import { createInputController, Input } from "../src/input"
import {
  createPasswordInputController,
  PasswordInput,
} from "../src/password-input"
import { Textarea } from "../src/textarea"
import { mounted, tick } from "./helpers"

const still = (view: (h: Html.H<never>) => View.Content<never, any>) =>
  Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({ init: () => null, update: ($) => $.model, view })

const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  Effect.gen(function* () {
    el.value = text
    el.dispatchEvent(new InputEvent("input", { bubbles: true }))
    yield* tick
  })

const password = (
  h: Html.H<never>,
  controller?: ReturnType<typeof createPasswordInputController>
) =>
  PasswordInput(h, {
    key: "password",
    props: { value: "abc", controller },
    view: (input) =>
      input
        .root(h.div)
        .children(input.control(h.input).attr("aria-label", "Password")),
  })

// A value the parent never updates stays, like a controlled input in React.
test("a controlled input or textarea keeps a value the parent doesn't update", () =>
  mounted(
    still((h) =>
      h.div.children(
        Input(h, {
          key: "input",
          props: { value: "abc" },
          view: (input) => input.root(h.input),
        }),
        Textarea(h, {
          key: "textarea",
          props: { value: "abc" },
          view: (textarea) => textarea.root(h.textarea),
        })
      )
    ),
    (root) =>
      Effect.gen(function* () {
        const input = root.querySelector("input")!
        const textarea = root.querySelector("textarea")!
        yield* type(input, "abcz")
        yield* type(textarea, "abcz")
        expect(input.value).toBe("abc")
        expect(textarea.value).toBe("abc")
      })
  ))

test("a controlled password input keeps a value the parent doesn't update", () =>
  mounted(
    still((h) => password(h)),
    (root) =>
      Effect.gen(function* () {
        const input = root.querySelector("input")!
        yield* type(input, "abcz")
        yield* type(input, "abczy")
        expect(input.value).toBe("abc")
      })
  ))

test("clearing a controlled password input from a button leaves the button's value alone", () => {
  const controller = createPasswordInputController()
  return mounted(
    still((h) =>
      h.div.children(
        password(h, controller),
        h.button.attr("value", "go").children("Clear")
      )
    ),
    (root) =>
      Effect.gen(function* () {
        const button = root.querySelector("button")!
        const click = new MouseEvent("click", { bubbles: true })
        button.dispatchEvent(click)
        controller.clear({ event: click })
        yield* tick
        expect(button.value).toBe("go")
      })
  )
})

test("clearing a controlled field from another input writes its value only to the field", () => {
  const passwordController = createPasswordInputController()
  const inputController = createInputController()
  return mounted(
    still((h) =>
      h.div.children(
        password(h, passwordController),
        Input(h, {
          key: "token",
          props: { value: "abc", controller: inputController },
          view: (input) =>
            input
              .root(h.input)
              .attrs({ "aria-label": "Token", type: "password" }),
        }),
        h.input.attrs({ type: "button", value: "Clear" }),
        h.input.attrs({ "aria-label": "Name", value: "Ada" })
      )
    ),
    (root) =>
      Effect.gen(function* () {
        const [first, second, button, name] = root.querySelectorAll("input")
        for (const controller of [passwordController, inputController]) {
          for (const el of [button!, name!]) {
            const click = new MouseEvent("click", { bubbles: true })
            el.dispatchEvent(click)
            controller.clear({ event: click })
            yield* tick
          }
        }
        expect(button!.value).toBe("Clear")
        expect(name!.value).toBe("Ada")
        expect(first!.value).toBe("abc")
        expect(second!.value).toBe("abc")
      })
  )
})

const Message = UiSchema.TaggedEnum({
  Changed: { value: Schema.String },
})

test("a controlled input shows what its parent accepts", () => {
  let accepted = ""
  const App = Html.component({
    name: "App",
    model: Schema.String,
    message: Message,
  }).make({
    init: () => "",
    update: ($, message) =>
      Message.match(message, {
        Changed: ({ value }) =>
          value.length <= 3 ? $.set((accepted = value)) : $.model,
      }),
    view: (h, value) =>
      Input(h, {
        props: { value },
        onEmit: (event) =>
          event._tag === "ValueChange"
            ? Message.Changed({ value: event.args[0] })
            : undefined,
        view: (input) => input.root(h.input),
      }),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      const input = root.querySelector("input")!
      for (const text of ["a", "ab", "abc", "abcd"]) {
        yield* type(input, text)
      }
      expect(accepted).toBe("abc")
      expect(input.value).toBe("abc")
    })
  )
})

test("a controlled input keeps its element as the text changes", () => {
  const App = Html.component({
    name: "App",
    model: Schema.String,
    message: Message,
  }).make({
    init: () => "",
    update: ($, message) =>
      Message.match(message, { Changed: ({ value }) => $.set(value) }),
    view: (h, value) =>
      h.div.children(
        Input(h, {
          props: { value },
          onEmit: (event) =>
            event._tag === "ValueChange"
              ? Message.Changed({ value: event.args[0] })
              : undefined,
          view: (input) => input.root(h.input).attr("aria-label", "Name"),
        }),
        h.output(value)
      ),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      const input = root.querySelector("input")!
      yield* type(input, "ab")
      expect(root.querySelector("output")!.textContent).toBe("ab")
      expect(root.querySelector("input")).toBe(input)
    })
  )
})

test("an input in a field follows an element that changes after it mounts", () => {
  const Swap = UiSchema.TaggedEnum({ Swapped: {} })
  const App = Html.component({
    name: "App",
    model: Schema.Boolean,
    message: Swap,
  }).make({
    init: () => true,
    update: ($) => $.set(false),
    view: (h, area) =>
      h.div.children(
        h.button.on("click", () => Swap.Swapped()).children("Swap"),
        Field(h, {
          view: (field) =>
            field.root(h.div).children(
              field.label(h.label).children("Notes"),
              Input(h, {
                view: (input) =>
                  input.root(field.control(area ? h.textarea : h.input)),
              })
            ),
        })
      ),
  })
  return mounted(App, (root) =>
    Effect.gen(function* () {
      expect(root.querySelector("[data-slot=input]")!.tagName).toBe("TEXTAREA")
      root.querySelector("button")!.click()
      yield* tick
      expect(root.querySelector("[data-slot=input]")!.tagName).toBe("INPUT")
    })
  )
})
