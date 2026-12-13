import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { HoverCard } from "../src/hover-card"
import { contents } from "../src/primitive"
import { renderToString } from "./helpers"

const card = (open: boolean) =>
  Html.component({
    name: "Card",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      HoverCard(h, {
        props: { defaultOpen: open },
        view: (card) =>
          contents(h).children(
            card.trigger(h.a).attr("href", "/ada").children("@ada"),
            card.present("content")
              ? card.content(h.div).children("Ada Lovelace")
              : null
          ),
      }),
  })

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a hover card", () => {
  it("a closed card renders its link only", async () => {
    const html = await renderToString(card(false))
    expect(typeof window).toBe("undefined")
    expect(html).toContain('href="/ada"')
    expect(html).not.toContain("Ada Lovelace")
  })

  it("an open card renders its content", async () => {
    expect(await renderToString(card(true))).toContain("Ada Lovelace")
  })
})
