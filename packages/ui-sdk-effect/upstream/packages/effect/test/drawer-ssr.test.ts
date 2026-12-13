import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import {
  ConnectedDrawer,
  createDrawerController,
  Drawer,
  type DrawerOptions,
} from "../src/drawer"
import { contents } from "../src/primitive"
import { renderToString } from "./helpers"

const render = (view: (h: Html.H<never>) => View.Content<never, any>) =>
  renderToString(
    Html.component({
      name: "Example",
      model: Schema.Null,
      message: Schema.Never,
    }).make({ init: () => null, update: ($) => $.model, view })
  )

// A drawer with only its content, which holds "Body".
const body = (props: DrawerOptions) => (h: Html.H<never>) =>
  Drawer(h, {
    props,
    view: (d) =>
      d.present("content") ? d.content(h.div).children("Body") : contents(h),
  })

// Runs with no DOM: any access to window or document during render throws.
describe("drawer server rendering", () => {
  const drawer = (open: boolean) => (h: Html.H<never>) =>
    Drawer(h, {
      props: { defaultOpen: open, snapPoints: [0.5, 1], side: "start" },
      view: (d) =>
        contents(h).children(
          d.trigger(h.button).children("Move goal"),
          d.present("backdrop") ? d.backdrop(h.div) : null,
          d.present("content")
            ? d
                .content(h.div)
                .children(
                  d.handle(h.button).attr("aria-label", "Resize"),
                  d.title(h.h2).children("Move goal"),
                  d.description(h.p).children("Set your daily activity goal."),
                  d.close(h.button).children("Cancel")
                )
            : null
        ),
    })

  test("a closed drawer renders its trigger only", async () => {
    const html = await render(drawer(false))
    expect(typeof window).toBe("undefined")
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain('role="dialog"')
  })

  test("an open drawer renders its content in place, modal, at its first snap point", async () => {
    const html = await render(drawer(true))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('data-snap-point="0.5"')
    expect(html).not.toContain("popover=")
    expect(html).toContain("<h2")
  })

  test.each(["controlled", "uncontrolled"])(
    "an initially open %s drawer starts at its configured nonmodal snap point",
    async (mode) => {
      const html = await render(
        body({
          ...(mode === "controlled" ? { open: true } : { defaultOpen: true }),
          snapPoints: [0.25, 1],
          defaultSnapPoint: 0.25,
          modalAbove: 0.25,
        })
      )
      expect(html).toContain('data-snap-point="0.25"')
      expect(html).toContain("data-interactive")
      expect(html).not.toContain('aria-modal="true"')
    }
  )

  test("an initially controlled open drawer above its modal threshold renders as modal", async () => {
    const html = await render(
      body({
        open: true,
        snapPoints: [0.25, 1],
        defaultSnapPoint: 1,
        modalAbove: 0.25,
      })
    )
    expect(html).toContain('data-snap-point="1"')
    expect(html).not.toContain("data-interactive")
    expect(html).toContain('aria-modal="true"')
  })

  test("a logical side renders as its left-to-right edge until the client reads the direction", async () => {
    expect(await render(drawer(true))).toContain('data-side="left"')
  })

  test("a shortcut renders inside a trigger, with neutral names until the client knows its platform", async () => {
    const html = await render((h) =>
      Drawer(h, {
        view: (d) => {
          const keys = { shortcut: "mod+g" }
          return d
            .trigger(h.button, keys)
            .children(
              "Move goal ",
              d
                .shortcut(h.span, keys)
                .children(d.stateOf("shortcut", keys).text)
            )
        },
      })
    )
    expect(html).toContain('aria-keyshortcuts="Control+G"')
    expect(html).toMatch(/<span[^>]*aria-hidden="true"[^>]*>⁦Ctrl\+G⁩<\/span>/)
  })

  test("a shortcut inside a trigger connected through a controller renders nothing until the client finds the drawer", async () => {
    const goal = createDrawerController()
    const html = await render((h) =>
      h.div.children(
        ConnectedDrawer(h, {
          key: "trigger",
          props: { controller: goal },
          view: (remote) => {
            const keys = { shortcut: "mod+g" }
            return remote
              .trigger(h.button, keys)
              .children(
                "Move goal ",
                remote
                  .shortcut(h.span, keys)
                  .children(remote.stateOf("shortcut", keys)?.text)
              )
          },
        }),
        Drawer(h, {
          key: "drawer",
          props: { controller: goal },
          view: (d) =>
            d.present("content")
              ? d.content(h.div).children(d.title(h.h2).children("Move goal"))
              : contents(h),
        })
      )
    )
    expect(html).toContain("Move goal")
    expect(html).not.toContain('data-slot="drawer-shortcut"')
  })
})
