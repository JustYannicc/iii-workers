// A toast's progress bar, which loads the first time one renders.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { createToaster, ToastRegion } from "../src/toast"
import { mounted, tick } from "./helpers"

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

it("a toast's progress bar carries its duration, and a toast that stays has none", () => {
  const toast = createToaster()
  const app = page((h) =>
    ToastRegion(h, {
      props: { toaster: toast },
      view: (region) =>
        region.region(h.section).children(
          region.list(h.ol).children(
            ...region.stateOf("region").toasts.map(({ toast: item }) => {
              const part = { id: item.id }
              return region
                .root(h.li.key(item.id), part)
                .children(
                  region.title(h.div, part).children(String(item.title)),
                  region.present("progress", part)
                    ? region.progress(h.div, part)
                    : null
                )
            })
          )
        ),
    })
  )
  return mounted(app, (root) =>
    Effect.gen(function* () {
      toast("Changes saved", { id: "saved", duration: 4000 })
      toast("Session expires soon", { id: "kept", duration: Infinity })
      yield* tick
      const bars = root.querySelectorAll<HTMLElement>(
        '[data-slot="toast-progress"]'
      )
      expect(bars).toHaveLength(1)
      const [bar] = bars
      expect(bar!.closest('[data-slot="toast"]')!.textContent).toBe(
        "Changes saved"
      )
      expect(bar!.getAttribute("aria-hidden")).toBe("true")
      expect(bar!.style.getPropertyValue("--toast-duration")).toBe("4000ms")
      toast.dismiss()
    })
  )
})
