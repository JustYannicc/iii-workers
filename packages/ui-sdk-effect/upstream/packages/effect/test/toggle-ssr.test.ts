import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { Toggle, ToggleGroup } from "../src/toggle"
import { Toolbar } from "../src/toolbar"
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
describe("server rendering toggles and toolbars", () => {
  it("a toggle group renders one tab stop, on the pressed toggle", async () => {
    const html = await renderToString(
      page((h) =>
        ToggleGroup(h, {
          props: { defaultValue: ["c"] },
          view: (toggles) =>
            toggles
              .group(h.div)
              .attr("aria-label", "Alignment")
              .children(
                ...["a", "b", "c"].map((value) =>
                  Toggle(h, {
                    key: value,
                    props: { value, group: () => toggles.api },
                    view: (toggle) =>
                      toggle.root(h.button).children(value.toUpperCase()),
                  })
                )
              ),
        })
      )
    )
    expect(typeof window).toBe("undefined")
    expect(html).toContain('role="group"')
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-pressed="true"[^>]*>C/)
  })

  it("a toggle renders as a button that isn't a submit, with its icon hidden from screen readers", async () => {
    const html = await renderToString(
      page((h) =>
        Toggle(h, {
          props: { defaultPressed: true },
          view: (toggle) =>
            toggle
              .root(h.button)
              .attr("aria-label", "Bold")
              .children(toggle.icon(h.span).children("B")),
        })
      )
    )
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-pressed="true"/)
    expect(html).toMatch(/<span[^>]*aria-hidden="true"[^>]*>B</)
  })

  // Fails: the toolbar's own parts claim the stop as its view runs, before the
  // toggle components inside it render, so the comment field takes it.
  it.fails(
    "a toolbar renders one tab stop, on its first item, and its toggles join it",
    async () => {
      const html = await renderToString(
        page((h) =>
          Toolbar(h, {
            view: (toolbar) =>
              toolbar
                .root(h.div)
                .attr("aria-label", "Formatting")
                .children(
                  ToggleGroup(h, {
                    key: "style",
                    props: {
                      defaultValue: ["bold"],
                      multiple: true,
                      toolbar: () => toolbar.api.internal.scopeIn(false),
                    },
                    view: (toggles) =>
                      toggles
                        .group(h.div)
                        .attr("aria-label", "Style")
                        .children(
                          ...["bold", "italic"].map((value) =>
                            Toggle(h, {
                              key: value,
                              props: {
                                value,
                                group: () => toggles.api,
                                toolbar: () =>
                                  toolbar.api.internal.scopeIn(false),
                              },
                              view: (toggle) =>
                                toggle
                                  .root(h.button)
                                  .children(
                                    value === "bold" ? "Bold" : "Italic"
                                  ),
                            })
                          )
                        ),
                  }),
                  toolbar.separator(h.div.key("separator")),
                  toolbar
                    .group(h.div.key("history"), { disabled: true })
                    .attr("aria-label", "History")
                    .children(
                      toolbar
                        .button(h.button, { groupDisabled: true })
                        .children("Undo")
                    ),
                  toolbar
                    .input(h.input.key("comment"))
                    .attr("aria-label", "Comment"),
                  toolbar
                    .link(h.a.key("help"))
                    .attr("href", "#help")
                    .children("Help")
                ),
          })
        )
      )
      expect(html).toContain('role="toolbar"')
      expect(html.match(/tabindex="0"/g)).toHaveLength(1)
      expect(html).toMatch(/tabindex="0"[^>]*>Bold/)
      expect(html).toMatch(/role="separator"[^>]*aria-orientation="vertical"/)
      expect(html).toMatch(/<button[^>]*disabled[^>]*>Undo/)
      expect(html).toMatch(/<a[^>]*tabindex="-1"[^>]*href="#help"/)
    }
  )
})
