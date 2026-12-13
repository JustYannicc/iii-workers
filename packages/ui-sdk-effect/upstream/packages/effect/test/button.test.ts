import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Button, type ButtonActionDetails } from "../src/button"
import { withSource } from "../src/observe"
import { mounted, tick } from "./helpers"

type Action = (
  event: Event | undefined,
  details: ButtonActionDetails
) => unknown

const saving = (action: Action) =>
  Html.component({
    name: "Saving",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Button(h, {
        props: { action },
        view: (button) => button.root(h.button).children("Save"),
      }),
  })

const settle = Effect.promise(async () => {
  for (let i = 0; i < 3; i++) {
    await Promise.resolve()
  }
})

test("a press hands the action how the button was pressed", () => {
  const sources: string[] = []
  return mounted(
    saving((_event, { source }) => sources.push(source)),
    (app) =>
      Effect.sync(() => {
        const el = app.querySelector("button")!
        withSource("agent", () => el.click())
        expect(sources).toEqual(["agent"])
      })
  )
})

test("the action runs with the event on the button and how it was pressed", () => {
  const calls: unknown[] = []
  return mounted(
    saving((event, details) =>
      calls.push(event?.currentTarget, details.source)
    ),
    (app) =>
      Effect.sync(() => {
        const el = app.querySelector("button")!
        withSource("keyboard", () => el.click())
        expect(calls).toEqual([el, "keyboard"])
      })
  )
})

test("an action's Promise keeps the button pending until it settles", () => {
  let finish = () => {}
  const wait = () => new Promise<void>((resolve) => (finish = resolve))
  return mounted(saving(wait), (app) =>
    Effect.gen(function* () {
      const el = app.querySelector("button")!
      el.click()
      yield* settle
      expect(el.getAttribute("aria-busy")).toBe("true")
      finish()
      yield* settle
      yield* tick
      expect(el.hasAttribute("aria-busy")).toBe(false)
    })
  )
})

const Toggled = Html.component({
  name: "Toggled",
  model: Schema.Boolean,
  message: Schema.TaggedUnion({ Toggled: {} }),
}).make({
  init: () => true,
  update: ($) => $.set(!$.model),
  view: (h, link) =>
    h.div.children(
      h.button
        .class("toggle")
        .on("click", () => ({ _tag: "Toggled" as const }))
        .children("Toggle"),
      Button(h, {
        props: { disabled: !link },
        view: (button) =>
          button
            .root(link ? h.a.attr("href", "#x") : h.button)
            .children("Open"),
      })
    ),
})

test("a part follows a render that changes after it mounts", () =>
  mounted(Toggled, (app) =>
    Effect.gen(function* () {
      const toggle = app.querySelector<HTMLElement>(".toggle")!
      expect(app.querySelector("[data-slot=button]")!.tagName).toBe("A")
      toggle.click()
      yield* tick
      const button = app.querySelector("[data-slot=button]")!
      expect(button.tagName).toBe("BUTTON")
      expect(button.hasAttribute("disabled")).toBe(true)
      toggle.click()
      yield* tick
      expect(
        app.querySelector("[data-slot=button]")!.getAttribute("href")
      ).toBe("#x")
    })
  ))
