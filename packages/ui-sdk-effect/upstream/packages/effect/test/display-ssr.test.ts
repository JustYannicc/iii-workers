import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Avatar } from "../src/avatar"
import { Meter } from "../src/meter"
import { Progress } from "../src/progress"
import { renderToString } from "./helpers"

const render = (view: (h: Html.H<never>) => View.Content<never, any>) =>
  renderToString(
    Html.component({
      name: "Example",
      model: Schema.Null,
      message: Schema.Never,
    }).make({ init: () => null, update: ($) => $.model, view })
  )

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering avatars, progress bars and meters", () => {
  test("an avatar renders its fallback, and its image hidden so it starts loading", async () => {
    const html = await render((h) =>
      Avatar(h, {
        view: (avatar) =>
          avatar
            .root(h.span)
            .children(
              avatar.image(h.img).attrs({ src: "/ada.png", alt: "Ada" }),
              avatar.present("fallback")
                ? avatar.fallback(h.span).children("AL")
                : null
            ),
      })
    )
    expect(typeof window).toBe("undefined")
    expect(html).toMatch(
      /<img(?=[^>]*src="\/ada.png")(?=[^>]*aria-hidden="true")/
    )
    expect(html).toContain(">AL</span>")
  })

  test("a fallback with a delay isn't in the server markup", async () => {
    const fallback = { delay: 500 }
    expect(
      await render((h) =>
        Avatar(h, {
          view: (avatar) =>
            avatar
              .root(h.span)
              .children(
                avatar.present("fallback", fallback)
                  ? avatar.fallback(h.span, fallback).children("AL")
                  : null
              ),
        })
      )
    ).not.toContain("AL")
  })

  test("a progress bar renders its value in English until the page's language is known", async () => {
    const html = await render((h) =>
      Progress(h, {
        props: { value: 0.5, max: 1, locale: undefined },
        view: (progress) =>
          progress
            .root(h.div)
            .children(
              progress.value(h.span).children(progress.stateOf("value").text),
              progress.track(h.div).children(progress.indicator(h.div))
            ),
      })
    )
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="0.5"/)
    expect(html).toContain('aria-valuetext="50%"')
    expect(html).toContain(">50%</span>")
    // The indicator's width and the root's variable are inline, so the bar is right before hydration.
    expect(html).toContain("--progress-value:50%")
    expect(html).toMatch(
      /data-slot="progress-indicator"[^>]*style="[^"]*width:50%/
    )
  })

  test("a meter renders its value, width and variable before hydration", async () => {
    const html = await render((h) =>
      Meter(h, {
        props: { value: 3, min: 1, max: 5 },
        view: (meter) =>
          meter
            .root(h.div)
            .children(
              meter.value(h.span).children(meter.stateOf("value").text),
              meter.track(h.div).children(meter.indicator(h.div))
            ),
      })
    )
    expect(html).toMatch(/role="meter"[^>]*aria-valuenow="3"/)
    expect(html).toContain('aria-valuetext="50%"')
    expect(html).toContain("--meter-value:50%")
    expect(html).toMatch(
      /data-slot="meter-indicator"[^>]*style="[^"]*width:50%/
    )
    expect(html).toContain(">50%</span>")
  })
})
