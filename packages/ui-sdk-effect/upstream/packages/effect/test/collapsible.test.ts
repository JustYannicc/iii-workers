import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Collapsible } from "../src/collapsible"
import { mounted, tick } from "./helpers"

describe("collapsible", () => {
  test("opens on press and renders its panel", () => {
    const log: string[] = []
    const App = Html.component({
      name: "App",
      model: Schema.Null,
      message: Schema.Never,
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        Collapsible(h, {
          props: {
            onOpenChange: (open, details) =>
              void log.push(`${open}:${details.reason}`),
          },
          view: (collapsible) =>
            collapsible
              .root(h.div)
              .class("c")
              .children(
                collapsible
                  .trigger(h.button)
                  .class(
                    collapsible.stateOf("trigger").open
                      ? "is-open"
                      : "is-closed"
                  )
                  .on("click", () => {
                    log.push("user click")
                    return undefined
                  })
                  .children("Details"),
                collapsible.present("panel")
                  ? collapsible
                      .panel(h.div)
                      .class("panel")
                      .children(
                        h.p(
                          collapsible.stateOf("panel").open ? "open" : "closed"
                        )
                      )
                  : null
              ),
        }),
    })
    return mounted(App, (app) =>
      Effect.gen(function* () {
        const trigger = app.querySelector("button")!
        expect(trigger.getAttribute("aria-expanded")).toBe("false")
        expect(trigger.className).toBe("is-closed")
        expect(app.querySelector(".panel")).toBeNull()
        trigger.click()
        yield* tick
        expect(log).toEqual(["user click", "true:trigger-press"])
        expect(trigger.getAttribute("aria-expanded")).toBe("true")
        expect(trigger.className).toBe("is-open")
        expect(app.querySelector(".panel")?.textContent).toBe("open")
        expect(trigger.getAttribute("aria-controls")).toBe(
          app.querySelector(".panel")!.id
        )
      })
    )
  })
})
