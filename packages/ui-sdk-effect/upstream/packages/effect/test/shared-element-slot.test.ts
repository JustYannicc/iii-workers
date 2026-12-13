// @vitest-environment happy-dom
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Menu } from "../src/menu"
import { Popover } from "../src/popover"
import { Toolbar } from "../src/toolbar"
import { Tooltip } from "../src/tooltip"

const tick = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 30))
)

const mounted = <A>(
  component: Parameters<typeof BrowserHost.mountEffect>[0],
  test: (app: HTMLElement) => Effect.Effect<A>
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* Effect.acquireRelease(
          Effect.sync(() =>
            document.body.appendChild(document.createElement("div"))
          ),
          (element) => Effect.sync(() => element.remove())
        )
        yield* BrowserHost.mountEffect(component as never, {}, app)
        yield* tick
        return yield* test(app)
      })
    )
  )

// A menu trigger that's also a toolbar button: one element, two parts.
const ToolbarMenu = Html.component({
  name: "ToolbarMenu",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Toolbar(h, {
      view: (toolbar) =>
        Menu(h, {
          view: (menu) =>
            toolbar
              .root(h.div)
              .attr("aria-label", "Document")
              .children(
                menu
                  .trigger(toolbar.button(h.button))
                  .attr("id", "share")
                  .children("Share"),
                toolbar
                  .button(menu.trigger(h.button))
                  .attr("id", "export")
                  .children("Export"),
                menu.present("content")
                  ? menu
                      .content(h.div)
                      .children(
                        menu.item(h.div, { value: "email" }).children("Email")
                      )
                  : null
              ),
        }),
    }),
})

// A popover trigger that's also a tooltip trigger.
const TooltipPopover = Html.component({
  name: "TooltipPopover",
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
              popover
                .trigger(tooltip.trigger(h.button))
                .attr("id", "details")
                .children("Details"),
              popover.present("content")
                ? popover.content(h.div).children("Details")
                : null
            ),
        }),
    }),
})

it("a menu trigger that's a toolbar button keeps the menu trigger's data-slot", () =>
  mounted(ToolbarMenu, (app) =>
    Effect.gen(function* () {
      const button = app.querySelector<HTMLButtonElement>("#share")!
      expect(button.dataset.slot).toBe("menu-trigger")
      button.click()
      yield* tick
      expect(button.getAttribute("aria-expanded")).toBe("true")
      expect(button.dataset.slot).toBe("menu-trigger")
      button.click()
      yield* tick
      expect(button.getAttribute("aria-expanded")).toBe("false")
      expect(button.dataset.slot).toBe("menu-trigger")
      // Either way round.
      expect(app.querySelector<HTMLElement>("#export")!.dataset.slot).toBe(
        "menu-trigger"
      )
    })
  ))

it("a popover trigger that's a tooltip trigger keeps the popover trigger's data-slot", () =>
  mounted(TooltipPopover, (app) =>
    Effect.gen(function* () {
      const button = app.querySelector<HTMLButtonElement>("#details")!
      expect(button.dataset.slot).toBe("popover-trigger")
      button.click()
      yield* tick
      expect(button.dataset.slot).toBe("popover-trigger")
    })
  ))
