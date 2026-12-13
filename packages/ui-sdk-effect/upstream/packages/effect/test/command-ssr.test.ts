import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Command, type CommandData } from "../src/command"
import { renderToString } from "./helpers"

type Parts = Parameters<NonNullable<Parameters<typeof Command>[1]["view"]>>[0]
type H = Html.H<never>

// The list's data entries as items, each keyed by its value.
const dataItems = (h: H, command: Parts, items: CommandData) =>
  items.map((entry) => {
    const value =
      typeof entry === "string" ? entry : (entry as { value: string }).value
    return command.item(h.div.key(value), { value }).children(value)
  })

const component = (
  props: Parameters<typeof Command>[1]["props"],
  list: (h: H, command: Parts) => ReturnType<Parts["list"]>
) =>
  Html.component({
    name: "Example",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Command(h, {
        props,
        view: (command) =>
          command
            .root(h.div)
            .children(
              command.input(h.input).attr("aria-label", "Search commands"),
              list(h, command)
            ),
      }),
  })

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a command list", () => {
  test("data commands render ranked for the query, with the field and the list", async () => {
    const html = await renderToString(
      component(
        {
          items: ["Settings", "Calendar", "Reset settings"],
          defaultQuery: "set",
        },
        (h, command) =>
          command
            .list(h.div)
            .children(...dataItems(h, command, command.stateOf("list").items))
      )
    )
    expect(typeof window).toBe("undefined")
    expect(html).toMatch(/<input[^>]*role="combobox"[^>]*value="set"/)
    expect(html).toContain('role="listbox"')
    expect(html.indexOf("Reset settings")).toBeGreaterThan(
      html.indexOf(">Settings<")
    )
    expect(html).not.toContain("Calendar")
  })

  test("only the current page renders, and shortcuts start neutral", async () => {
    const html = await renderToString(
      component({ defaultPages: ["theme"] }, (h, command) =>
        command.list(h.div).children(
          command.present("page", {})
            ? command
                .item(h.div.key("profile"), {
                  value: "profile",
                  shortcut: "mod+p",
                })
                .children(
                  "Profile",
                  command
                    .shortcut(h.span, { id: "profile", shortcut: "mod+p" })
                    .children(
                      command.stateOf("shortcut", {
                        id: "profile",
                        shortcut: "mod+p",
                      }).text
                    )
                )
            : null,
          command.present("page", { value: "theme" })
            ? command
                .item(h.div.key("dark"), { value: "dark", inPage: "theme" })
                .children("Dark")
            : null
        )
      )
    )
    expect(html).toContain("Dark")
    expect(html).not.toContain("Profile")
  })

  test("a composed list renders once, beside the input", async () => {
    const html = await renderToString(
      component({ items: ["Settings"] }, (h, command) =>
        command
          .list(h.div)
          .children(
            command
              .item(h.div.key("profile"), { value: "profile" })
              .children("Profile")
          )
      )
    )
    expect(html.match(/role="listbox"/g)).toHaveLength(1)
    expect(html).toContain("Profile")
  })
})
