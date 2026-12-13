import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Accordion } from "../src/accordion"
import { Carousel } from "../src/carousel"
import { NavigationMenu } from "../src/navigation-menu"
import { Pagination } from "../src/pagination"
import { Resizable } from "../src/resizable"
import { ScrollArea } from "../src/scroll-area"
import { Tabs } from "../src/tabs"
import { renderToString } from "./helpers"

type H = Html.H<never>

const render = (view: (h: H) => View.Content<never, any>) =>
  renderToString(
    Html.component({
      name: "Example",
      model: Schema.Null,
      message: Schema.Never,
    }).make({ init: () => null, update: ($) => $.model, view })
  )

// Runs with no DOM: any access to window, document or storage during render
// throws. Effect UI renders boolean attributes as `=""`, so matches allow it.

describe("server rendering tabs", () => {
  const tabs =
    (defaultValue: string, kept: Record<string, boolean> = {}) =>
    (h: H) =>
      Tabs(h, {
        props: { defaultValue },
        view: (t) =>
          t.root(h.div).children(
            t
              .list(h.div)
              .attr("aria-label", "Settings")
              .children(
                t.tab(h.button, { value: "a" }).children("A"),
                t.tab(h.button, { value: "b" }).children("B"),
                t.indicator(h.span)
              ),
            ...["a", "b"].map((value) => {
              const props = { value, keepMounted: kept[value] }
              return t.present("panel", props)
                ? t
                    .panel(h.div.key(value), props)
                    .children(`Panel ${value.toUpperCase()}`)
                : null
            })
          ),
      })

  test("renders the selected tab as the tab stop and only its panel", async () => {
    const html = await render(tabs("b"))
    expect(typeof window).toBe("undefined")
    expect(html).toContain('role="tablist"')
    expect(html).toMatch(
      /aria-selected="true"[^>]*tabindex="0"|tabindex="0"[^>]*aria-selected="true"/
    )
    expect(html).toContain("Panel B")
    expect(html).not.toContain("Panel A")
  })

  test("kept panels render hidden", async () => {
    const html = await render(tabs("a", { b: true }))
    expect(html).toMatch(/<div[^>]*\shidden[\s>=][^>]*>Panel B/)
  })
})

describe("server rendering an accordion", () => {
  const accordion =
    (
      props: { defaultValue: string[]; hiddenUntilFound?: boolean },
      keepMounted?: boolean
    ) =>
    (h: H) =>
      Accordion(h, {
        props,
        view: (a) =>
          a.root(h.div).children(
            ...["a", "b"].map((value) => {
              const panel = { value, keepMounted }
              return a
                .item(h.div.key(value), { value })
                .children(
                  a
                    .header(h.h3, { value })
                    .children(
                      a
                        .trigger(h.button, { value })
                        .children(`Trigger ${value}`)
                    ),
                  a.present("panel", panel)
                    ? a.panel(h.div, panel).children(`Panel ${value}`)
                    : null
                )
            })
          ),
      })

  test("renders open panels with their content and leaves closed ones out", async () => {
    const html = await render(accordion({ defaultValue: ["b"] }))
    expect(html).toContain("<h3")
    expect(html).toMatch(/aria-expanded="true"[^>]*>Trigger b/)
    expect(html).toMatch(/aria-expanded="false"[^>]*>Trigger a/)
    expect(html).toContain('role="region"')
    expect(html).toContain("Panel b")
    expect(html).not.toContain("Panel a")
  })

  test("kept and findable panels render hidden, findable ones as until-found", async () => {
    const kept = await render(accordion({ defaultValue: ["b"] }, true))
    expect(kept).toMatch(/<div[^>]*\shidden[\s>=][^>]*>Panel a/)
    const findable = await render(
      accordion({ defaultValue: ["b"], hiddenUntilFound: true })
    )
    expect(findable).toMatch(/<div[^>]*hidden="until-found"[^>]*>Panel a/)
    expect(findable).toMatch(/<div(?![^>]*hidden)[^>]*>Panel b/)
  })
})

describe("server rendering a navigation menu", () => {
  const menu =
    (props: { defaultValue?: string; keepMounted?: boolean }) => (h: H) =>
      NavigationMenu(h, {
        props: { defaultValue: props.defaultValue },
        view: (m) => {
          const value = "products"
          const content = { value, keepMounted: props.keepMounted }
          return m
            .root(h.nav)
            .attr("aria-label", "Main")
            .children(
              m
                .list(h.ul)
                .children(
                  m
                    .item(h.li.key("products"), { value })
                    .children(
                      m.trigger(h.button, { value }).children("Products"),
                      m.present("content", content)
                        ? m
                            .content(h.div, content)
                            .children(
                              m
                                .link(h.a, { id: "analytics" })
                                .attr("href", "/analytics")
                                .children("Analytics")
                            )
                        : null
                    ),
                  m
                    .item(h.li.key("pricing"))
                    .children(
                      m
                        .link(h.a, { id: "pricing", current: true })
                        .attr("href", "/pricing")
                        .children("Pricing")
                    )
                ),
              m.indicator(h.div),
              m.viewport(h.div)
            )
        },
      })

  test("a closed menu is a navigation landmark with collapsed buttons and the current link", async () => {
    const html = await render(menu({}))
    expect(html).toMatch(/<nav[^>]*aria-label="Main"/)
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-current="page"')
    expect(html).not.toContain("Analytics")
  })

  test("an open menu renders its panel in place, shown", async () => {
    const html = await render(menu({ defaultValue: "products" }))
    expect(html).toContain('aria-expanded="true"')
    expect(html).toMatch(/aria-controls="[^"]+-content-products"/)
    expect(html).toContain("Analytics")
    expect(html).not.toMatch(
      /data-slot="navigation-menu-content"[^>]*\shidden[\s>=]/
    )
  })

  test("a closed panel kept mounted is in the HTML, hidden", async () => {
    const html = await render(menu({ keepMounted: true }))
    expect(html).toContain("Analytics")
    expect(html).toMatch(
      /data-slot="navigation-menu-content"[^>]*\shidden[\s>=]/
    )
  })
})

describe("server rendering a resizable group", () => {
  test("panels take their default size as their basis, and the rest grow into what's left", async () => {
    const html = await render((h) =>
      Resizable(h, {
        props: { autoSaveId: "editor" },
        view: (group) =>
          group.root(h.div).children(
            group.panel(h.div.key("sidebar"), {
              id: "sidebar",
              defaultSize: 25,
            }),
            group
              .handle(h.div.key("handle-1"), { id: "handle-1" })
              .attr("aria-label", "Resize sidebar"),
            group.panel(h.div.key("main"), { id: "main" }),
            group
              .handle(h.div.key("handle-2"), { id: "handle-2" })
              .attr("aria-label", "Resize preview"),
            group.panel(h.div.key("preview"), {
              id: "preview",
              defaultSize: "240px",
            })
          ),
      })
    )
    expect(html).toContain("flex:0 1 var(--resizable-panel-size, 25%)")
    expect(html).toContain("flex:1 1 var(--resizable-panel-size, 0px)")
    expect(html).toContain("flex:0 1 var(--resizable-panel-size, 240px)")
    expect(html).toContain('role="separator"')
    expect(html).toContain('aria-orientation="vertical"')
    expect(html).not.toContain("tabindex")
    expect(html).not.toContain("aria-valuenow")
  })
})

describe("server rendering a scroll area", () => {
  const rendered = render((h) =>
    ScrollArea(h, {
      props: { stickToEnd: true },
      view: (area) =>
        area
          .root(h.div)
          .children(
            area
              .viewport(h.div)
              .attr("aria-label", "Messages")
              .children(area.content(h.div).children("Hello")),
            area.scrollbar(h.div).children(area.thumb(h.div)),
            area.scrollToEnd(h.button).children("Jump to latest")
          ),
    })
  )

  test("the viewport scrolls and hides native scrollbars already, so they never flash", async () => {
    expect(await rendered).toMatch(
      /data-slot="scroll-area-viewport"[^>]*style="overflow:auto;scrollbar-width:none"/
    )
  })

  test("the scrollbar is hidden from screen readers, and from view until the content is measured", async () => {
    const html = await rendered
    expect(html).toMatch(
      /data-slot="scroll-area-scrollbar"[^>]*aria-hidden="true"/
    )
    expect(html).toMatch(/data-slot="scroll-area-scrollbar"[^>]*display:none/)
  })

  test("the content resets the per-frame variables, and the button is a button", async () => {
    const html = await rendered
    expect(html).toContain("--scroll-area-overflow-y-start:initial")
    expect(html).toMatch(
      /<button[^>]*type="button"[^>]*>Jump to latest<\/button>/
    )
  })
})

describe("server rendering a carousel", () => {
  const slides = (
    h: H,
    c: Parameters<NonNullable<Parameters<typeof Carousel>[1]["view"]>>[0],
    names: string[]
  ) =>
    c
      .viewport(h.div)
      .children(
        c
          .content(h.div)
          .children(
            ...names.map((name) =>
              c.item(h.div.key(name), { id: name }).children(name)
            )
          )
      )

  test("renders the pattern's roles and native snapping, so it pages before hydration", async () => {
    const html = await render((h) =>
      Carousel(h, {
        props: { defaultPage: 2 },
        view: (c) =>
          c
            .root(h.div)
            .attr("aria-label", "Featured")
            .children(
              slides(h, c, ["One", "Two"]),
              c.previous(h.button).children("Previous"),
              c.next(h.button).children("Next"),
              c
                .indicatorGroup(h.div)
                .attr("aria-label", "Choose a slide")
                .children(
                  ...[1, 2].map((page) =>
                    c
                      .indicator(h.button.key(String(page)), {
                        id: String(page),
                        page,
                      })
                      .children(String(page))
                  )
                )
            ),
      })
    )
    expect(html).toContain('aria-roledescription="carousel"')
    expect(html).toContain('aria-roledescription="slide"')
    expect(html).toContain("scroll-snap-type:x mandatory")
    expect(html).toContain("scroll-snap-align:start")
    expect(html).toMatch(/aria-selected="true"[^>]*>2</)
    // Slides aren't hidden until they're measured, so nothing is lost without JavaScript.
    expect(html).not.toContain("inert")
  })

  test("a rotating carousel renders its toggle's state and turns the live region off", async () => {
    const html = await render((h) =>
      Carousel(h, {
        props: { defaultPlaying: true },
        view: (c) =>
          c
            .root(h.div)
            .attr("aria-label", "Featured")
            .children(
              c
                .playToggle(h.button)
                .children(c.stateOf("play-toggle").playing ? "Stop" : "Start"),
              slides(h, c, ["One"])
            ),
      })
    )
    expect(html).toContain(">Stop<")
    expect(html).toContain('aria-live="off"')
  })
})

describe("server rendering a pagination", () => {
  // Links with getHref, buttons without.
  const pages = (getHref?: (page: number) => string) => (h: H) =>
    Pagination(h, {
      props: { pageCount: 10, defaultPage: 5, getHref },
      view: (p) =>
        p
          .root(h.nav)
          .attr("aria-label", "Pages")
          .children(
            p.list(h.ul).children(
              p
                .item(h.li.key("previous"))
                .children(
                  p.previous(getHref ? h.a : h.button).children("Previous")
                ),
              ...p.stateOf("list").items.map((item, index) =>
                p.item(h.li.key(`item-${index}`)).children(
                  typeof item === "number"
                    ? p
                        .link(getHref ? h.a : h.button, {
                          page: item,
                          id: String(item),
                        })
                        .children(String(item))
                    : p
                        .ellipsis(h.span, { id: `ellipsis-${index}` })
                        .children("…")
                )
              ),
              p
                .item(h.li.key("next"))
                .children(p.next(getHref ? h.a : h.button).children("Next"))
            )
          ),
    })

  test("the server renders the landmark, the range and the current page", async () => {
    const html = await render(pages())
    expect(html).toMatch(/<nav[^>]*aria-label="Pages"/)
    expect(html).toContain('role="list"')
    expect(html).toMatch(/aria-current="page"[^>]*>5</)
    expect(html.match(/aria-hidden="true"[^>]*>…/g)).toHaveLength(2)
  })

  test("with getHref the server renders links that work before hydration", async () => {
    const html = await render(pages((page) => `/results?page=${page}`))
    expect(html).toContain('href="/results?page=4"')
    expect(html).toContain('href="/results?page=6"')
    expect(html).not.toContain('type="button"')
  })
})
