import { Mount, Subscription, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import type { ConfirmEntry, ConfirmOptions } from "@ui-sdk/core/alert-dialog"
import {
  overlays as sharedOverlays,
  type OverlayEntry,
  type Overlays,
} from "@ui-sdk/core/overlays"
import { toasterInternals } from "@ui-sdk/core/renderer"
import type { Toaster, ToastItem } from "@ui-sdk/core/toast"
import { Effect, Schema, Stream } from "effect"
import { AlertDialog } from "./alert-dialog"
import { contents } from "./primitive"
import { type ToastContent, ToastRegion, type ToastRegionParts } from "./toast"

/**
 * Props for the toast regions the overlay host renders: the region's
 * options, like `side`, and attributes for its element, like `class`.
 * @experimental
 */
type OverlayHostToastProps = {
  side?: "top" | "bottom"
  align?: "start" | "center" | "end"
  maxVisible?: number
  expanded?: boolean
  shortcut?: string | null
  [attribute: string]: unknown
}

/**
 * What the overlay host hands `renderToast` for each toast: the toast, and
 * its item in the region.
 * @experimental
 */
type OverlayHostToast = {
  readonly toast: ToastItem<ToastContent>["toast"]
  readonly item: ToastItem<ToastContent>
}

/**
 * Renders one toast of a region the overlay host renders, like a
 * `ToastRegion`'s view renders each: its `root` part and the parts inside it.
 * @experimental
 */
type OverlayHostRenderToast = (
  h: Html.H<never>,
  region: ToastRegionParts,
  toast: OverlayHostToast
) => View.Content<never>

/**
 * The overlay host's props.
 * @experimental
 */
type OverlayHostProps = {
  /**
   * The registry it renders, read as it mounts.
   * @defaultValue the shared `overlays`, which `toast()` and `confirm()` open into
   */
  readonly overlays?: Overlays
  /** Props for the toast regions it renders, like `side` and `class`. */
  readonly toast?: OverlayHostToastProps
  /**
   * Renders each toast of the regions it renders.
   * @defaultValue its title, description, action and cancel, from its data
   */
  readonly renderToast?: OverlayHostRenderToast
}

// The region options it hands the primitive. The rest are attributes.
const regionOptions = new Set([
  "side",
  "align",
  "maxVisible",
  "expanded",
  "shortcut",
  "pendingAnnouncement",
  "debug",
])

const HostProps = Schema.declare(
  (value): value is OverlayHostProps =>
    typeof value === "object" && value !== null,
  { identifier: "UiSdk.OverlayHostProps" }
)

const HostMessage = UiSchema.TaggedEnum({
  // An overlay opened or closed, or a toaster's region was placed or removed.
  Changed: {},
})
type HostMessage = typeof HostMessage.Type

// The questions a host has opened. One a host leaves unopened is answered
// with no when that host goes, so its caller isn't left waiting.
const opened = new WeakSet<ConfirmEntry>()

const answerNo = (question: ConfirmEntry) => {
  if (!opened.has(question)) {
    opened.add(question)
    question.done()
  }
}

// Opens a hosted question once its alert dialog attached the controller,
// which happens as the dialog starts in the page, after this element mounts.
const OpenWhenAttached = Mount.makeStream(
  "UiSdk.OpenWhenAttached",
  { args: { entry: Schema.Any } },
  (_node, { entry }) => {
    const question = entry as ConfirmEntry
    return Stream.fromEffect(
      Effect.sync(() => {
        let frame = 0
        const attempt = () => {
          if (opened.has(question)) {
            return
          }
          // `open()` does nothing until the controller attached.
          if (question.controller && isAttached(question.controller)) {
            opened.add(question)
            question.open()
          } else if (frame++ < 60) {
            requestAnimationFrame(attempt)
          }
        }
        queueMicrotask(attempt)
      })
    ).pipe(
      Stream.concat(Stream.never),
      Stream.ensuring(Effect.sync(() => answerNo(question))),
      Stream.drain
    )
  }
)

const attached = Symbol.for("ui-sdk.controller.attached")
const isAttached = (controller: unknown) =>
  !!(controller as { [attached]?: boolean })[attached]

// A toast rendered from its data, with the parts.
const dataToast: OverlayHostRenderToast = (h, region, { toast }) => {
  const part = { id: toast.id }
  return region.root(h.li.key(toast.id), part).children(
    h.div.children(
      toast.title != null
        ? region.title(h.div, part).children(String(toast.title))
        : null,
      toast.description != null
        ? region.description(h.div, part).children(String(toast.description))
        : null
    ),
    toast.action
      ? region
          .action(h.button, { id: `${toast.id}-action`, toast: toast.id })
          .attr("type", "button")
          .children(String(toast.action.label))
      : null,
    toast.cancel
      ? region
          .close(h.button, {
            id: `${toast.id}-close`,
            toast: toast.id,
            action: toast.cancel.onCancel,
          })
          .attr("type", "button")
          .children(String(toast.cancel.label))
      : null
  )
}

// Region attributes split from its options.
function splitToastProps(props: OverlayHostToastProps | undefined) {
  const options: Record<string, unknown> = {}
  const attributes: Record<string, string> = {}
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key === "max") {
      options.maxVisible = value
    } else if (regionOptions.has(key)) {
      options[key] = value
    } else if (typeof value === "string" || typeof value === "number") {
      attributes[key] = String(value)
    }
  }
  return { options, attributes }
}

/**
 * Renders what `toast()` and `confirm()` open, from anywhere in the app.
 * Mount it once, near the root. A `ToastRegion` you place yourself takes
 * over its toaster.
 * @experimental
 */
const OverlayHost = Html.component({
  name: "OverlayHost",
  props: HostProps,
  model: Schema.Number,
  message: HostMessage,
}).make({
  init: () => 0,
  update: ($) => $.model + 1,
  subscriptions: ({ props }) => {
    const registry = props.overlays ?? sharedOverlays
    return [
      Subscription.direct<Overlays, HostMessage>(
        "ui-sdk-overlays",
        undefined,
        registry,
        (_context, { emit }) => {
          const changed = () => emit(HostMessage.Changed())
          // Each toaster's region shows until the app places one of its own.
          const toasters = new Map<Toaster<unknown>, () => void>()
          const watch = () => {
            const live = new Set<Toaster<unknown>>()
            for (const entry of registry.entries()) {
              if (entry.type !== "toaster") {
                continue
              }
              const { toaster } = entry.data as { toaster: Toaster<unknown> }
              live.add(toaster)
              if (!toasters.has(toaster)) {
                let placed = toasterInternals(toaster).hasPlacedRegion()
                toasters.set(
                  toaster,
                  toaster.subscribe(() => {
                    const now = toasterInternals(toaster).hasPlacedRegion()
                    if (now !== placed) {
                      placed = now
                      changed()
                    }
                  })
                )
              }
            }
            for (const [toaster, stop] of toasters) {
              if (!live.has(toaster)) {
                stop()
                toasters.delete(toaster)
              }
            }
          }
          watch()
          const unsubscribe = registry.subscribe(() => {
            watch()
            changed()
          })
          // Counted only in a page, once it runs there.
          const release = registry.attachHost()
          changed()
          return () => {
            release()
            unsubscribe()
            if (!registry.hasHost()) {
              for (const entry of registry.entries()) {
                if (entry.type === "confirm") {
                  answerNo(entry.data as ConfirmEntry)
                }
              }
            }
            toasters.forEach((stop) => stop())
            toasters.clear()
          }
        }
      ),
    ]
  },
  // The model counts changes since the host ran in a page. Until then, like
  // on a server, it shows nothing, so the page hydrates what it renders.
  view: (h, changes) => {
    if (changes === 0) {
      return contents(h)
    }
    const registry = h.props.overlays ?? sharedOverlays
    const { options, attributes } = splitToastProps(h.props.toast)
    const render = h.props.renderToast ?? dataToast
    return contents(h).children(
      ...registry.entries().map((entry: OverlayEntry) => {
        if (entry.type === "toaster") {
          const { toaster } = entry.data as { toaster: Toaster<ToastContent> }
          if (toasterInternals(toaster).hasPlacedRegion()) {
            return null
          }
          return ToastRegion(h, {
            key: entry.id,
            props: { ...options, toaster, placed: false } as never,
            view: (region) =>
              region
                .region(h.section)
                .attrs(attributes)
                .children(
                  region.list(h.ol).children(
                    ...region.stateOf("region").toasts.map((item) =>
                      render(h as never, region, {
                        toast: item.toast as OverlayHostToast["toast"],
                        item: item as OverlayHostToast["item"],
                      })
                    )
                  )
                ),
          })
        }
        if (entry.type === "confirm") {
          const question = entry.data as ConfirmEntry
          const asked = (question.payload ?? {}) as Partial<ConfirmOptions>
          return AlertDialog(h, {
            key: entry.id,
            props: {
              controller: question.controller,
              onOpenChangeComplete: (open: boolean) => {
                if (!open) {
                  question.done()
                }
              },
            } as never,
            view: (dialog) =>
              contents(h)
                .onMount(OpenWhenAttached({ entry: question }))
                .children(
                  dialog.present("backdrop") ? dialog.backdrop(h.div) : null,
                  dialog.present("content")
                    ? dialog.content(h.div).children(
                        dialog.title(h.h2).children(asked.title ?? ""),
                        asked.description
                          ? dialog.description(h.p).children(asked.description)
                          : null,
                        h.div.children(
                          dialog
                            .close(h.button)
                            .attr("type", "button")
                            .children(asked.cancelLabel ?? "Cancel"),
                          dialog
                            .close(h.button, { value: "confirm" })
                            .attr("type", "button")
                            .children(asked.confirmLabel ?? "Continue")
                        )
                      )
                    : null
                ),
          })
        }
        return null
      })
    )
  },
})

export { createOverlays, overlays } from "@ui-sdk/core/overlays"
export type { OverlayEntry, Overlays } from "@ui-sdk/core/overlays"

export {
  OverlayHost,
  type OverlayHostProps,
  type OverlayHostRenderToast,
  type OverlayHostToast,
  type OverlayHostToastProps,
}
