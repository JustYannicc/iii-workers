// A button-like part writes `type="button"` only on an element that takes it.
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { expect, test } from "vitest"
import { Button } from "../src/button"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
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

test("a button part on a link has no type on the server", async () => {
  const html = await renderToString(
    page((h) =>
      Button(h, {
        view: (button) =>
          button.root(h.a).attr("href", "/docs").children("Docs"),
      })
    )
  )
  expect(html).toContain('href="/docs"')
  expect(html).not.toContain("type=")
})

test("a trigger on a link has no type on the server", async () => {
  const html = await renderToString(
    page((h) =>
      Popover(h, {
        view: (popover) =>
          contents(h).children(
            popover.trigger(h.a).attr("href", "#profile").children("Profile")
          ),
      })
    )
  )
  expect(html).toContain('href="#profile"')
  expect(html).not.toContain("type=")
})

test("a button keeps its type, and an element keeps the type it sets", async () => {
  const html = await renderToString(
    page((h) =>
      contents(h).children(
        Button(h, {
          key: "save",
          view: (button) => button.root(h.button).children("Save"),
        }),
        Button(h, {
          key: "feed",
          view: (button) =>
            button
              .root(h.a)
              .attrs({ href: "/feed.xml", type: "application/rss+xml" })
              .children("Feed"),
        })
      )
    )
  )
  expect(html).toContain('type="button"')
  expect(html).toContain('type="application/rss+xml"')
})
