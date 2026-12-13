import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { contents } from "../src/primitive"
import {
  fromText,
  TokenInput,
  type TokenInputRenderToken,
  TokenInputTokens,
} from "../src/token-input"
import { mounted, tick } from "./helpers"

const Named = Html.component({
  name: "Named",
  model: Schema.UndefinedOr(Schema.String),
  message: Schema.TaggedUnion({ Named: {} }),
}).make({
  init: () => undefined,
  update: () => "prompt",
  view: (h, name) =>
    h.div(
      h.button
        .class("name")
        .attr("type", "button")
        .on("click", () => ({ _tag: "Named" as const }))
        .children("Name"),
      h.form.children(
        TokenInput(h, {
          props: { defaultValue: ["Hello"], name },
          view: (input) =>
            contents(h).children(
              input.editor(h.div).attr("aria-label", "Prompt"),
              input.state.name ? input.formInput(h.textarea) : null
            ),
        })
      )
    ),
})

it("a token input named after mount renders the textarea its form submits", () =>
  mounted(Named, (app) =>
    Effect.gen(function* () {
      app.querySelector<HTMLElement>(".name")!.click()
      yield* tick
      expect(new FormData(app.querySelector("form")!).get("prompt")).toBe(
        "Hello"
      )
    })
  ))

// What each token's host shows: its content, then its kind.
const hosts = () =>
  [...document.querySelectorAll("[data-slot='token-input-host']")].map(
    (host) => host.textContent
  )

const renderToken: TokenInputRenderToken = (h, token, { label }) =>
  token.token(h.span).children(label)

// The editor takes TokenInputTokens while `custom` is on, as Solid's takes
// `renderToken`.
const Custom = Html.component({
  name: "Custom",
  model: Schema.Boolean,
  message: Schema.TaggedUnion({ Toggled: {} }),
}).make({
  init: () => true,
  update: ($) => !$.model,
  view: (h, custom) =>
    h.div(
      h.button
        .class("toggle")
        .on("click", () => ({ _tag: "Toggled" as const }))
        .children("Toggle"),
      TokenInput(h, {
        props: { defaultValue: fromText("Open [@routes.ts](file:routes.ts)") },
        view: (input) => {
          const editor = input.editor(h.div).attr("aria-label", "Prompt")
          return custom
            ? editor.onMount(
                TokenInputTokens({ input: input.instance, render: renderToken })
              )
            : editor
        },
      })
    ),
})

it("tokens a token input starts with show only what the render function renders, or their label without it", () =>
  mounted(Custom, (app) =>
    Effect.gen(function* () {
      const toggle = app.querySelector<HTMLElement>(".toggle")!
      const tokens = () =>
        document.querySelectorAll("[data-slot='token-input-token']").length
      expect(hosts()).toEqual(["routes.ts file"])
      expect(tokens()).toBe(1)
      toggle.click()
      yield* tick
      const without = { hosts: hosts(), tokens: tokens() }
      toggle.click()
      yield* tick
      expect(hosts()).toEqual(["routes.ts file"])
      expect(tokens()).toBe(1)
      expect(without).toEqual({ hosts: ["routes.ts file"], tokens: 0 })
    })
  ))

// Style attributes written in the browser, which a policy without
// `style-src-attr` refuses. happy-dom writes a style set through the CSSOM
// as the attribute too, which a policy allows, so those don't count.
function styleAttributeWrites(run: () => Promise<void>) {
  const written: string[] = []
  let cssom = 0
  const through = <T extends object>(owner: T, name: string) => {
    const own = Object.getOwnPropertyDescriptor(owner, name)!
    const wrap = (write: (...args: any[]) => unknown) =>
      function (this: unknown, ...args: any[]) {
        cssom++
        try {
          return write.apply(this, args)
        } finally {
          cssom--
        }
      }
    Object.defineProperty(
      owner,
      name,
      own.set
        ? { ...own, set: wrap(own.set) }
        : { ...own, value: wrap(own.value) }
    )
    return () => Object.defineProperty(owner, name, own)
  }
  const restores = [
    through(CSSStyleDeclaration.prototype, "cssText"),
    through(CSSStyleDeclaration.prototype, "setProperty"),
    through(CSSStyleDeclaration.prototype, "removeProperty"),
    through(HTMLElement.prototype, "style"),
  ]
  const setAttribute = Element.prototype.setAttribute
  Element.prototype.setAttribute = function (name: string, value: string) {
    if (name.toLowerCase() === "style" && cssom === 0) {
      written.push(`${this.localName}: ${value}`)
    }
    setAttribute.call(this, name, value)
  }
  return run()
    .then(() => written)
    .finally(() => {
      Element.prototype.setAttribute = setAttribute
      restores.forEach((restore) => restore())
    })
}

it("a token input rendered in the browser writes no style attribute, so a policy without style-src-attr allows it", async () => {
  const written = await styleAttributeWrites(() =>
    mounted(Named, (app) =>
      Effect.gen(function* () {
        app.querySelector<HTMLElement>(".name")!.click()
        yield* tick
        const input = app.querySelector("textarea")!
        expect(input.style.position).toBe("absolute")
        expect(input.parentElement!.style.display).toBe("contents")
      })
    )
  )
  expect(written).toEqual([])
})
