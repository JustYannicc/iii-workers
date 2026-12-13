import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatShortcut } from "@ui-sdk/core"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { Menu, type MenuOptions } from "../src/menu"
import { contents } from "../src/primitive"
import { renderToString } from "./helpers"

type Parts = Parameters<NonNullable<Parameters<typeof Menu>[1]["view"]>>[0]
type H = Html.H<never>

const example = (
  props: MenuOptions,
  view: (h: H, menu: Parts) => View.Content<never, unknown>
) =>
  Html.component({
    name: "Example",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => Menu(h, { props, view: (menu) => view(h, menu) }),
  })

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a menu", () => {
  it("of several triggers, only the first renders the id", async () => {
    const html = await renderToString(
      example({}, (h, menu) =>
        contents(h).children(
          menu.trigger(h.button.key("row")).children("Row actions"),
          menu.trigger(h.button.key("quick")).children("Quick actions"),
          menu.present("content")
            ? menu
                .content(h.div)
                .children(menu.item(h.div, { value: "edit" }).children("Edit"))
            : null
        )
      )
    )
    expect(html.match(/ id="[^"]*-trigger"/g)).toHaveLength(1)
    expect(html).toMatch(/-trigger"[^>]*>Row actions</)
  })

  it("a closed menu renders its trigger only", async () => {
    const html = await renderToString(
      example({}, (h, menu) =>
        contents(h).children(
          menu.trigger(h.button).children("File"),
          menu.present("content")
            ? menu
                .content(h.div)
                .children(
                  menu.item(h.div, { value: "new" }).children("New file")
                )
            : null
        )
      )
    )
    expect(typeof window).toBe("undefined")
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('role="menu"')
  })

  it("an open menu renders its content with neutral shortcuts", async () => {
    const html = await renderToString(
      example({ defaultOpen: true }, (h, menu) =>
        contents(h).children(
          menu.trigger(h.button).children("File"),
          menu.present("content")
            ? menu.content(h.div).children(
                menu
                  .item(h.div.key("new"), { value: "new", shortcut: "mod+n" })
                  .children(
                    "New file",
                    menu
                      .shortcut(h.span)
                      .children(formatShortcut("mod+n", menu.state.apple))
                  ),
                Menu(h, {
                  key: "share",
                  props: { parent: menu.api },
                  view: (sub) =>
                    contents(h).children(
                      sub.trigger(h.div).children("Share"),
                      sub.present("content")
                        ? sub
                            .content(h.div)
                            .children(
                              sub
                                .item(h.div, { value: "email" })
                                .children("Email")
                            )
                        : null
                    ),
                })
              )
            : null
        )
      )
    )
    expect(html).toContain('role="menu"')
    expect(html).toContain('aria-keyshortcuts="Control+N"')
    expect(html).toContain("Ctrl+N")
    expect(html).toContain('aria-expanded="false"')
  })

  it("data menus render on the server", async () => {
    const items = [
      { value: "new", label: "New file" },
      { type: "separator" as const },
    ]
    const html = await renderToString(
      example({ defaultOpen: true, items }, (h, menu) =>
        contents(h).children(
          menu.trigger(h.button).children("File"),
          menu.present("content")
            ? menu
                .content(h.div)
                .children(
                  ...items.map((entry, index) =>
                    entry.type === "separator"
                      ? menu.separator(h.div.key(`separator-${index}`))
                      : menu
                          .item(h.div.key(entry.value), { value: entry.value })
                          .children(entry.label)
                  )
                )
            : null
        )
      )
    )
    expect(html).toContain('role="menuitem"')
    expect(html).toContain('role="separator"')
  })
})
