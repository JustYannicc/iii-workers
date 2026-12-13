import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { contents } from "../src/primitive"
import {
  ConnectedTooltip,
  createTooltipController,
  Tooltip,
} from "../src/tooltip"
import { renderToString } from "./helpers"

const page = (view: (h: Html.H<never>) => unknown) =>
  Html.component({
    name: "Page",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: view as never,
  })

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a tooltip", () => {
  it("a closed tooltip is in the HTML, hidden, and already describes its trigger", async () => {
    const html = await renderToString(
      page((h) =>
        Tooltip(h, {
          props: { shortcut: "mod+s" },
          view: (tooltip) =>
            contents(h).children(
              tooltip.trigger(h.button).children("Save"),
              tooltip.present("content")
                ? tooltip
                    .content(h.div)
                    .children(
                      "Save your changes ",
                      tooltip
                        .shortcut(h.kbd)
                        .children(tooltip.stateOf("shortcut").text)
                    )
                : null
            ),
        })
      )
    )
    expect(typeof window).toBe("undefined")
    expect(html).toMatch(/aria-describedby="[^"]+-content"/)
    expect(html).toContain('aria-keyshortcuts="Control+S"')
    expect(html).toContain('role="tooltip"')
    expect(html).toContain("hidden")
    expect(html).toContain("Ctrl+S")
  })

  it("a tooltip that labels its trigger names it from the server HTML", async () => {
    const html = await renderToString(
      page((h) =>
        Tooltip(h, {
          props: { type: "label" },
          view: (tooltip) =>
            contents(h).children(
              tooltip
                .trigger(h.button)
                .children(h.svg.attr("aria-hidden", "true")),
              tooltip.present("content")
                ? tooltip.content(h.div).children("Bold")
                : null
            ),
        })
      )
    )
    expect(html).toMatch(/aria-labelledby="[^"]+-content"/)
    expect(html).not.toContain("aria-describedby")
  })

  it("a shortcut inside a trigger connected through a controller renders nothing until the client finds the tooltip", async () => {
    const save = createTooltipController()
    const html = await renderToString(
      page((h) =>
        h.div(
          ConnectedTooltip(h, {
            key: "trigger",
            props: { controller: save },
            view: (remote) =>
              remote
                .trigger(h.button)
                .children(
                  "Save ",
                  remote
                    .shortcut(h.kbd)
                    .children(remote.stateOf("shortcut")?.text)
                ),
          }),
          Tooltip(h, {
            key: "tooltip",
            props: { controller: save, shortcut: "mod+s" },
            view: (tooltip) =>
              contents(h).children(
                tooltip.present("content")
                  ? tooltip.content(h.div).children("Save your changes")
                  : null
              ),
          })
        )
      )
    )
    expect(html).toContain("Save")
    expect(html).not.toContain('data-slot="tooltip-shortcut"')
  })

  it("an open tooltip renders shown", async () => {
    const html = await renderToString(
      page((h) =>
        Tooltip(h, {
          props: { defaultOpen: true },
          view: (tooltip) =>
            contents(h).children(
              tooltip.trigger(h.button).children("Save"),
              tooltip.present("content")
                ? tooltip.content(h.div).children("Save your changes")
                : null
            ),
        })
      )
    )
    expect(html).toContain("data-open")
    expect(html).not.toMatch(/role="tooltip"[^>]*hidden/)
  })
})
