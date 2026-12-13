import { resizable } from "@ui-sdk/core/resizable"
import { createParts } from "./create-parts"

/**
 * Panels laid out along an orientation, resized by dragging or moving their
 * handles with keys. The `layout` option and `onLayoutChange` control it.
 * Its `view` gets the parts: `root`, `panel` and `handle`.
 * @experimental
 */
const Resizable = /* @__PURE__ */ createParts(resizable, {
  root: "div",
  panel: "div",
  handle: "div",
})

export {
  createResizableController,
  resizableStorageKey,
} from "@ui-sdk/core/resizable"
export type {
  ResizableApi,
  ResizableChangeOptions,
  ResizableController,
  ResizableHandleProps,
  ResizableHandleState,
  ResizableLayoutChangeDetails,
  ResizableLayoutChangeReason,
  ResizableLayoutCommitDetails,
  ResizableOptions,
  ResizablePanelProps,
  ResizablePanelState,
  ResizablePrimitive,
  ResizableSize,
  ResizableState,
  ResizableStorage,
} from "@ui-sdk/core/resizable"

export { Resizable }
