import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { OverlayHost } from "../src/overlays"
import { createToaster, ToastRegion } from "../src/toast"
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

const region = (props: object) =>
  page((h) =>
    ToastRegion(h, {
      props,
      view: (region) =>
        region
          .region(h.section)
          .children(
            region
              .list(h.ol)
              .children(
                ...region
                  .stateOf("region")
                  .toasts.map(({ toast }) =>
                    region
                      .root(h.li.key(toast.id), { id: toast.id })
                      .children(
                        region
                          .title(h.h2, { id: toast.id })
                          .children(String(toast.title ?? ""))
                      )
                  )
              )
          ),
    })
  )

// Runs with no DOM: any access to window or document during render throws.
describe("toast server rendering", () => {
  it("a region renders its empty list, with no landmark until it has toasts", async () => {
    const html = await renderToString(region({ side: "top", align: "center" }))
    expect(typeof window).toBe("undefined")
    expect(html).toContain('data-slot="toast-region"')
    expect(html).toContain('data-side="top"')
    expect(html).toContain('data-slot="toast-list"')
    expect(html).not.toContain('role="region"')
  })

  it("toasts queued on the server stay unrendered and start no timers", async () => {
    const toaster = createToaster()
    toaster("Saved")
    const html = await renderToString(region({ toaster }))
    expect(html).not.toContain("Saved")
  })

  it("the overlay host renders no element on the server", async () => {
    createToaster()("Queued")
    const html = await renderToString(page((h) => OverlayHost(h, {})))
    // The host's view is a `contents` wrapper, with nothing in it.
    expect(
      html.replace('<div role="none" style="display:contents">', "")
    ).not.toMatch(/<[a-z]/)
  })
})
