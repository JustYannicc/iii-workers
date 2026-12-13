// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Tabs } from "../src/tabs"

const tick = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 30))
)

const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)

const values = ["account", "password", "billing"]

const AppMessage = UiSchema.TaggedEnum({
  ChangedTabs: { value: Schema.NullOr(Schema.String) },
})

const App = Html.component({
  name: "App",
  model: Schema.String,
  message: AppMessage,
}).make({
  init: () => "",
  update: ($, message) =>
    AppMessage.match(message, { ChangedTabs: ({ value }) => value ?? "" }),
  view: (h, action) =>
    h.div(
      Tabs(h, {
        props: { defaultValue: "account" },
        onEmit: {
          ValueChange: ({ args }) => AppMessage.ChangedTabs({ value: args[0] }),
        },
        view: (tabs) =>
          tabs
            .root(h.div)
            .class("tabs")
            .children(
              tabs
                .list(h.div)
                .attr("aria-label", "Settings")
                .children(
                  ...values.map((value) =>
                    tabs
                      .tab(h.button.key(value), {
                        value,
                        disabled: value === "billing",
                      })
                      .children(value)
                  )
                ),
              ...values
                .filter((value) => tabs.present("panel", { value }))
                .map((value) =>
                  tabs
                    .panel(h.div.key(value), { value })
                    .children(`${value} panel`)
                )
            ),
      }),
      h.output(action)
    ),
})

it("renders tabs and selects one on click", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* container
        yield* BrowserHost.mountEffect(App, {}, app)
        yield* tick
        const tabs = [...app.querySelectorAll('[role="tab"]')]
        expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
          "true",
          "false",
          "false",
        ])
        expect(
          app.querySelector('[role="tablist"]')!.getAttribute("aria-label")
        ).toBe("Settings")
        expect(app.querySelector(".tabs")).not.toBeNull()
        expect(app.querySelectorAll('[role="tabpanel"]').length).toBe(1)
        ;(tabs[1] as HTMLElement).click()
        yield* tick
        const after = [...app.querySelectorAll('[role="tab"]')]
        expect(after.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
          "false",
          "true",
          "false",
        ])
        expect(app.querySelector('[role="tabpanel"]')!.textContent).toBe(
          "password panel"
        )
        expect(app.querySelector("output")!.textContent).toBe("password")
      })
    )
  ))
