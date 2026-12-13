// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import {
  ConnectedPopover,
  createPopoverController,
  Popover,
} from "../src/popover"

const controller = createPopoverController()

const tick = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 30))
)

const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)

const AppMessage = UiSchema.TaggedEnum({
  Opened: { open: Schema.Boolean },
})

const App = Html.component({
  name: "App",
  model: Schema.String,
  message: AppMessage,
}).make({
  init: () => "",
  update: ($, message) =>
    AppMessage.match(message, {
      Opened: ({ open }) => (open ? "open" : "closed"),
    }),
  view: (h, last) =>
    h.div(
      Popover(h, {
        onEmit: (event) =>
          event._tag === "OpenChange"
            ? AppMessage.Opened({ open: event.args[0] })
            : undefined,
        view: (popover) =>
          h.div.children(
            popover.trigger(h.button).children("Profile"),
            popover.present("content")
              ? popover
                  .content(h.div)
                  .class("popup")
                  .children(
                    popover.title(h.h2).children("Edit profile"),
                    popover.close(h.button).children("Close")
                  )
              : null
          ),
      }),
      h.output(last)
    ),
})

const Remote = Html.component({ name: "Remote", model: Schema.Null }).make({
  init: () => null,
  view: (h) =>
    h.div(
      Popover(h, {
        props: { controller },
        view: (popover) =>
          popover.present("content")
            ? popover.content(h.div).class("popup").children("Shared")
            : h.span("closed"),
      }),
      ConnectedPopover(h, {
        props: { controller },
        view: (remote) => remote.trigger(h.button).children("Share"),
      })
    ),
})

it("opens from a trigger connected through its controller", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* container
        yield* BrowserHost.mountEffect(Remote, {}, app)
        yield* tick
        const trigger = app.querySelector("button")!
        expect(trigger.getAttribute("aria-haspopup")).toBe("dialog")
        expect(trigger.getAttribute("aria-expanded")).toBe("false")
        trigger.click()
        yield* tick
        expect(app.querySelector(".popup")!.textContent).toBe("Shared")
        expect(trigger.getAttribute("aria-expanded")).toBe("true")
      })
    )
  ))

it("opens from its trigger and closes from its close button", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* container
        yield* BrowserHost.mountEffect(App, {}, app)
        yield* tick
        const trigger = app.querySelector("button")!
        expect(trigger.getAttribute("aria-expanded")).toBe("false")
        expect(app.querySelector(".popup")).toBeNull()
        trigger.click()
        yield* tick
        const popup = app.querySelector(".popup")!
        expect(popup).not.toBeNull()
        expect(trigger.getAttribute("aria-expanded")).toBe("true")
        expect(popup.getAttribute("role")).toBe("dialog")
        const title = popup.querySelector("h2")!
        expect(popup.getAttribute("aria-labelledby")).toBe(title.id)
        expect(app.querySelector("output")!.textContent).toBe("open")
        ;(popup.querySelector("button") as HTMLElement).click()
        yield* tick
        expect(trigger.getAttribute("aria-expanded")).toBe("false")
        expect(app.querySelector("output")!.textContent).toBe("closed")
      })
    )
  ))
