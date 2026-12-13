// @vitest-environment happy-dom
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { afterAll, beforeAll, expect, it } from "vitest"
import { Dialog } from "../src/dialog"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { mounted, tick } from "./helpers"

// A phone: a narrow screen with a coarse pointer.
const matchMedia = window.matchMedia
beforeAll(() => {
  window.matchMedia = ((media: string) => ({
    matches: true,
    media,
    addEventListener() {},
    removeEventListener() {},
  })) as never
})
afterAll(() => {
  window.matchMedia = matchMedia
})

const app = (popup: typeof Popover | typeof Dialog) =>
  Html.component({ name: "App", model: Schema.Null }).make({
    init: () => null,
    view: (h) =>
      h.div.children(
        (popup as typeof Popover)(h, {
          props: { defaultOpen: true, presentation: "auto" },
          view: (parts) => {
            const panel = parts
              .content(h.div)
              .class("popup")
              .children(parts.title(h.h2).children("Edit profile"))
            return contents(h).children(
              parts.trigger(h.button).children("Profile"),
              parts.present("content")
                ? parts.present("viewport")
                  ? parts.viewport(h.div).children(panel)
                  : panel
                : null
            )
          },
        })
      ),
  })

it.each([
  ["popover", Popover],
  ["dialog", Dialog],
] as const)(
  "a %s open from the start moves into a new viewport once it's a sheet",
  (_name, popup) =>
    mounted(app(popup), (page) =>
      Effect.gen(function* () {
        yield* tick
        const viewport = page.querySelector<HTMLElement>(
          '[data-slot$="-viewport"]'
        )!
        expect(viewport.querySelector(".popup")).not.toBeNull()
        // Nothing of the content it presented as before is left on it.
        expect(viewport.hasAttribute("data-side")).toBe(false)
        expect(viewport.hasAttribute("aria-labelledby")).toBe(false)
        expect(viewport.style.top).toBe("")
      })
    )
)
