// @vitest-environment happy-dom
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Accordion } from "../src/accordion"
import { Dialog } from "../src/dialog"
import { Popover } from "../src/popover"
import { Toolbar } from "../src/toolbar"
import {
  ConnectedTooltip,
  createTooltipController,
  Tooltip,
} from "../src/tooltip"

const tick = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 30))
)

const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)

const mounted = <A>(
  component: Parameters<typeof BrowserHost.mountEffect>[0],
  test: (app: HTMLElement) => Effect.Effect<A>
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* container
        yield* BrowserHost.mountEffect(component as never, {}, app)
        yield* tick
        return yield* test(app)
      })
    )
  )

// Two close buttons are two elements of one part with no key.
const Closes = Html.component({
  name: "Closes",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Dialog(h, {
      view: (dialog) =>
        h.div.children(
          dialog.trigger(h.button).class("open").children("Open"),
          dialog.present("content")
            ? dialog
                .content(h.div)
                .class("popup")
                .children(
                  dialog.close(h.button).class("first").children("Close"),
                  dialog.close(h.button).class("second").children("Done")
                )
            : null
        ),
    }),
})

it("gives every element of a part with no key its events", () =>
  mounted(Closes, (app) =>
    Effect.gen(function* () {
      for (const close of [".first", ".second"]) {
        app.querySelector<HTMLElement>(".open")!.click()
        yield* tick
        expect(app.querySelector(".popup")).not.toBeNull()
        app.querySelector<HTMLElement>(close)!.click()
        yield* tick
        expect(app.querySelector(".popup")).toBeNull()
      }
    })
  ))

// A tooltip's trigger rendered through a popover's: one element, two parts.
const Composed = Html.component({
  name: "Composed",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Popover(h, {
      view: (popover) =>
        Tooltip(h, {
          view: (tooltip) =>
            h.div.children(
              tooltip
                .trigger(popover.trigger(h.button))
                .class("trigger")
                .children("Profile"),
              popover.present("content")
                ? popover.content(h.div).class("popup").children("Panel")
                : null
            ),
        }),
    }),
})

it("composes two components' parts on one element", () =>
  mounted(Composed, (app) =>
    Effect.gen(function* () {
      const trigger = app.querySelector<HTMLElement>(".trigger")!
      expect(trigger.getAttribute("data-slot")).toContain("trigger")
      expect(trigger.getAttribute("aria-haspopup")).toBe("dialog")
      trigger.click()
      yield* tick
      expect(app.querySelector(".popup")).not.toBeNull()
      expect(trigger.getAttribute("aria-expanded")).toBe("true")
    })
  ))

const controller = createTooltipController()

const Remote = Html.component({
  name: "Remote",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div(
      Tooltip(h, {
        props: { controller },
        view: (tooltip) =>
          tooltip.present("content")
            ? tooltip.content(h.div).class("tip").children("Saved")
            : h.span("closed"),
      }),
      ConnectedTooltip(h, {
        props: { controller },
        view: (remote) => remote.trigger(h.button).children("Save"),
      })
    ),
})

it("binds a tooltip trigger connected through its controller", () =>
  mounted(Remote, (app) =>
    Effect.gen(function* () {
      const trigger = app.querySelector("button")!
      expect(trigger.getAttribute("data-slot")).toBe("tooltip-trigger")
      void controller.open()
      yield* tick
      expect(app.querySelector(".tip")).not.toBeNull()
    })
  ))

// Three buttons with no id: each is a part of its own, as React's useId makes them.
const Bar = Html.component({
  name: "Bar",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Toolbar(h, {
      view: (toolbar) =>
        toolbar
          .root(h.div)
          .attr("aria-label", "Format")
          .children(
            toolbar.button(h.button).children("Bold"),
            toolbar.button(h.button).children("Italic"),
            toolbar.button(h.button).children("Underline")
          ),
    }),
})

it("makes a part of each element of a slot that has no id or value", () =>
  mounted(Bar, (app) =>
    Effect.gen(function* () {
      const buttons = [...app.querySelectorAll("button")]
      expect(buttons.map((button) => button.tabIndex)).toEqual([0, -1, -1])
      buttons[0]!.focus()
      buttons[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      )
      yield* tick
      expect(document.activeElement).toBe(buttons[1])
    })
  ))

// An item's `onOpenChangeComplete` is a part's callback, so it's an event.
const Completes = Html.component({
  name: "Completes",
  model: Schema.Array(Schema.Boolean),
  message: Schema.TaggedUnion({ Completed: { open: Schema.Boolean } }),
}).make({
  init: () => [],
  update: ($, message) => [...$.model, message.open],
  view: (h, model) =>
    h.div.children(
      h.output.class("log").children(model.join(",")),
      Accordion(h, {
        onEmit: (event) =>
          event._tag === "ItemOpenChangeComplete"
            ? { _tag: "Completed" as const, open: event.args[0] }
            : undefined,
        view: (accordion) =>
          accordion
            .root(h.div)
            .children(
              accordion
                .item(h.div, { value: "one" })
                .children(
                  accordion
                    .header(h.h3, { value: "one" })
                    .children(
                      accordion
                        .trigger(h.button, { value: "one" })
                        .class("trigger")
                        .children("One")
                    ),
                  accordion.panel(h.div, { value: "one" }).children("Body")
                )
            ),
      })
    ),
})

it("sends a part's callbacks as its events", () =>
  mounted(Completes, (app) =>
    Effect.gen(function* () {
      app.querySelector<HTMLElement>(".trigger")!.click()
      yield* tick
      yield* tick
      expect(app.querySelector(".log")!.textContent).toBe("true")
    })
  ))
