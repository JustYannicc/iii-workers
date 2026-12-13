import { toastRegion } from "@ui-sdk/core/toast"
import { toastProgress } from "@ui-sdk/core/renderer"
import { createParts, type Parts } from "./create-parts"

/**
 * What a toast's title, description and button labels can be. A view renders
 * them as text.
 * @experimental
 */
type ToastContent = string

const tags = {
  region: "section",
  list: "div",
  root: "div",
  title: "h2",
  description: "p",
  progress: "div",
  action: "button",
  close: "button",
} as const

/**
 * The parts a `ToastRegion`'s `view` gets.
 * @experimental
 */
type ToastRegionParts = Parts<typeof toastRegion, typeof tags>

/**
 * Shows a toaster's toasts: a landmark region with a list, and the `root`,
 * `title`, `description`, `progress`, `action` and `close` parts of each toast.
 * Its `view` gets the parts: `region`, `list`, `root`, `title`, `description`, `progress`, `action` and `close`.
 * `progress` is a bar that runs out with the toast's timer: style its
 * animation with `--toast-duration`. Render it while `present("progress", { id })`,
 * which is false for a toast that stays until it's dismissed.
 * @experimental
 */
const ToastRegion = /* @__PURE__ */ createParts(toastRegion, tags, {
  name: "ToastRegion",
  // The progress bar loads the first time one renders.
  features: [toastProgress],
})

export type {
  Toast,
  ToastAction,
  ToastActionDetails,
  ToastActionProps,
  ToastButtonState,
  ToastCancel,
  ToastCloseProps,
  ToastDismissDetails,
  ToastDismissReason,
  Toaster,
  ToastItem,
  ToastOptions,
  ToastPauseReason,
  ToastProgressState,
  ToastRegionOptions,
  ToastRegionPrimitive,
  ToastRegionState,
  ToastState,
  ToastType,
} from "@ui-sdk/core/toast"

export { createToaster, toast } from "@ui-sdk/core/toast"

export { type ToastContent, ToastRegion, type ToastRegionParts }
