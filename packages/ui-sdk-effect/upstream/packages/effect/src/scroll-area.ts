import { scrollArea } from "@ui-sdk/core/scroll-area"
import { createParts } from "./create-parts"

/**
 * Groups the parts. The scrollbars are placed against it.
 * Its `view` gets the parts: `root`, `viewport`, `content`, `scrollbar`, `thumb`, `corner` and `scrollToEnd`.
 * @experimental
 */
const ScrollArea = /* @__PURE__ */ createParts(scrollArea, {
  root: "div",
  viewport: "div",
  content: "div",
  scrollbar: "div",
  thumb: "div",
  corner: "div",
  "scroll-to-end": "button",
})

export { createScrollAreaController } from "@ui-sdk/core/scroll-area"
export type {
  ScrollAreaController,
  ScrollAreaOptions,
  ScrollAreaPrimitive,
  ScrollAreaScrollOptions,
  ScrollAreaScrollToEndState,
  ScrollAreaScrollbarProps,
  ScrollAreaScrollbarState,
  ScrollAreaState,
  ScrollAreaThumbState,
  ScrollAreaType,
} from "@ui-sdk/core/scroll-area"

export { ScrollArea }
