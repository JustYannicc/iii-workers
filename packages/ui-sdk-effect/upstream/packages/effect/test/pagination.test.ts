import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Pagination, paginationRange } from "../src/pagination"
import { mounted, tick } from "./helpers"

type Parts = Parameters<
  NonNullable<Parameters<typeof Pagination>[1]["view"]>
>[0]

const Message = UiSchema.TaggedEnum({
  SetPage: { page: Schema.Number },
  SetFilter: { filter: Schema.String },
})
type Message = typeof Message.Type
type H = Html.H<Message>

const Model = Schema.Struct({ page: Schema.Number, filter: Schema.String })

const linkFor = (root: HTMLElement, page: number) =>
  [...root.querySelectorAll("button, a")].find(
    (link) => link.textContent === String(page)
  )

// The list's items, a link for each page and an ellipsis for each gap.
const range = (h: H, pagination: Parts, link: () => H["button"] | H["a"]) =>
  pagination
    .stateOf("list")
    .items.map((item, index) =>
      pagination
        .item(
          h.li.key(typeof item === "number" ? String(item) : `${item}-${index}`)
        )
        .children(
          typeof item === "number"
            ? pagination.link(link(), { page: item }).children(String(item))
            : pagination.ellipsis(h.span).children("…")
        )
    )

const app = (options: {
  pageCount: number
  href?: boolean
  onList?: (pagination: Parts) => void
}) =>
  Html.component({
    name: "App",
    model: Model,
    message: Message,
  }).make({
    init: () => ({ page: 1, filter: "open" }),
    update: ($, message) =>
      Message.match(message, {
        SetPage: ({ page }) => $.evolve({ page }),
        SetFilter: ({ filter }) => $.evolve({ filter }),
      }),
    view: (h, model) =>
      h.div.children(
        h.button
          .class("to-10")
          .on("click", () => Message.SetPage({ page: 10 })),
        h.button
          .class("done")
          .on("click", () => Message.SetFilter({ filter: "done" })),
        Pagination(h, {
          props: {
            page: model.page,
            pageCount: options.pageCount,
            getHref: options.href
              ? (page: number) => `/?status=${model.filter}&page=${page}`
              : undefined,
          },
          view: (pagination) => {
            options.onList?.(pagination)
            return pagination
              .root(h.nav)
              .attr("aria-label", "Pages")
              .children(
                pagination
                  .list(h.ul)
                  .children(
                    ...range(h, pagination, () =>
                      options.href ? h.a : h.button
                    )
                  )
              )
          },
        })
      ),
  })

it("a page change hands the list's children the new page with its own range, in one pass", () => {
  const renders: string[] = []
  return mounted(
    app({
      pageCount: 20,
      onList: (pagination) => {
        const state = pagination.stateOf("list")
        renders.push(`${state.page}: ${state.items.join(" ")}`)
      },
    }),
    (root) =>
      Effect.gen(function* () {
        renders.length = 0
        root.querySelector<HTMLElement>(".to-10")!.click()
        yield* tick
        expect(renders).toEqual([
          `10: ${paginationRange({ page: 10, pageCount: 20 }).join(" ")}`,
        ])
      })
  )
})

it("the links that stay in the range keep their elements as the page changes", () =>
  mounted(app({ pageCount: 20 }), (root) =>
    Effect.gen(function* () {
      const lastLink = linkFor(root, 20)
      expect(lastLink).toBeDefined()
      root.querySelector<HTMLElement>(".to-10")!.click()
      yield* tick
      expect(linkFor(root, 10)?.getAttribute("aria-current")).toBe("page")
      expect(linkFor(root, 20)).toBe(lastLink)
    })
  ))

it("a getHref that reads the model moves the links when the model changes", () =>
  mounted(app({ pageCount: 3, href: true }), (root) =>
    Effect.gen(function* () {
      const hrefOf = (page: number) =>
        [...root.querySelectorAll("a")]
          .find((link) => link.textContent === String(page))
          ?.getAttribute("href")
      expect(hrefOf(2)).toBe("/?status=open&page=2")
      root.querySelector<HTMLElement>(".done")!.click()
      yield* tick
      expect(hrefOf(2)).toBe("/?status=done&page=2")
    })
  ))

// Each link is its own part, keyed by its page, with its own id and state.
const Links = Html.component({
  name: "Links",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Pagination(h, {
      props: { page: 1, pageCount: 2 },
      view: (pagination) =>
        pagination.root(h.nav).children(
          pagination.list(h.ul).children(
            ...[1, 2].map((page) =>
              pagination
                .link(h.button.key(String(page)), { page })
                .attr("id", `page-${page}`)
                .children(
                  String(page),
                  pagination.stateOf("link", { page }).current
                    ? " (current)"
                    : ""
                )
            )
          )
        ),
    }),
})

it("renders two links as two parts with distinct ids", () =>
  mounted(Links, (root) =>
    Effect.sync(() => {
      const links = [...root.querySelectorAll("button")]
      expect(links.map((link) => link.id)).toEqual(["page-1", "page-2"])
      expect(links.map((link) => link.textContent)).toEqual([
        "1 (current)",
        "2",
      ])
      expect(links.map((link) => link.getAttribute("aria-current"))).toEqual([
        "page",
        null,
      ])
    })
  ))
