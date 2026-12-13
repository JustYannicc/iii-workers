import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { Menu } from "../src/menu"
import { Menubar } from "../src/menubar"
import { renderToString } from "./helpers"

const stops = (html: string) => html.match(/tabindex="0"/g)?.length ?? 0

const Editor = Html.component({
  name: "Editor",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Menubar(h, {
      view: (bar) => {
        const menubar = () => bar.api
        return bar
          .root(h.div)
          .attr("aria-label", "Editor")
          .children(
            Menu(h, {
              key: "file",
              props: { menubar },
              view: (menu) =>
                menu.trigger(h.button, { disabled: true }).children("File"),
            }),
            Menu(h, {
              key: "edit",
              props: { menubar },
              view: (menu) => menu.trigger(h.button).children("Edit"),
            })
          )
      },
    }),
})

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a menubar", () => {
  it("a menubar renders one tab stop, on its first enabled trigger", async () => {
    const html = await renderToString(Editor)
    expect(typeof window).toBe("undefined")
    expect(html).toContain('role="menubar"')
    expect(html.match(/role="menuitem"/g)).toHaveLength(2)
    expect(stops(html)).toBe(1)
    expect(html).toMatch(/tabindex="0"[^>]*>Edit</)
  })
})
