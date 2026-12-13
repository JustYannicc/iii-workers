import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Checkbox, CheckboxGroup } from "../src/checkbox"
import { Pagination } from "../src/pagination"
import { mounted, tick } from "./helpers"

const Message = UiSchema.TaggedEnum({
  Clicked: {},
  SetHref: { href: Schema.String },
})

// A disabled group refuses clicks on its own checkboxes, not on the author's
// button inside it, as in the other frameworks.
const Group = Html.component({
  name: "Group",
  model: Schema.Number,
  message: Message,
}).make({
  init: () => 0,
  update: ($, message) =>
    Message.match(message, {
      Clicked: () => $.model + 1,
      SetHref: () => $.model,
    }),
  view: (h, clicks) =>
    h.div.children(
      h.output.class("clicks").children(String(clicks)),
      CheckboxGroup(h, {
        props: { disabled: true, allValues: ["a"] },
        view: (group) =>
          group
            .group(h.div)
            .attr("aria-label", "Rows")
            .children(
              Checkbox(h, {
                key: "a",
                props: { value: "a", group: () => group.api },
                view: (checkbox) =>
                  checkbox.root(h.button).class("box").children("A"),
              }),
              h.button
                .class("own")
                .on("click", () => Message.Clicked())
                .children("Own")
            ),
      })
    ),
})

it("a disabled group lets the author's own button inside it work", () =>
  mounted(Group, (app) =>
    Effect.gen(function* () {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true })
      app.querySelector<HTMLElement>(".own")!.dispatchEvent(event)
      yield* tick
      expect(event.defaultPrevented).toBe(false)
      expect(app.querySelector(".clicks")!.textContent).toBe("1")
    })
  ))

// A link's href that turns into a script URL later is dropped, however its
// scheme is spelled.
const Links = Html.component({
  name: "Links",
  model: Schema.String,
  message: Message,
}).make({
  init: () => "/start",
  update: ($, message) =>
    Message.match(message, {
      Clicked: () => $.model,
      SetHref: ({ href }) => href,
    }),
  view: (h, href) =>
    h.div.children(
      h.button
        .class("bad")
        .on("click", () => Message.SetHref({ href: "java\tscript:alert(1)" })),
      Pagination(h, {
        props: { page: 1, pageCount: 1, getHref: () => href },
        view: (pagination) =>
          pagination
            .root(h.nav)
            .children(
              pagination
                .list(h.ul)
                .children(
                  pagination
                    .item(h.li)
                    .children(pagination.link(h.a, { page: 1 }).children("1"))
                )
            ),
      })
    ),
})

it("an href that becomes a script URL with a tab in its scheme is dropped", () =>
  mounted(Links, (app) =>
    Effect.gen(function* () {
      const link = app.querySelector("a")!
      expect(link.getAttribute("href")).toBe("/start")
      app.querySelector<HTMLElement>(".bad")!.click()
      yield* tick
      expect(link.getAttribute("href") ?? "").not.toContain("script")
    })
  ))
