import { collapsible } from "@ui-sdk/core/collapsible"
import { createParts } from "./create-parts"

/**
 * A panel of content that a button shows and hides.
 * Its `view` gets the parts: `root`, `trigger` and `panel`.
 * @experimental
 */
const Collapsible = /* @__PURE__ */ createParts(collapsible, {
  root: "div",
  trigger: "button",
  panel: "div",
})

export { createCollapsibleController } from "@ui-sdk/core/collapsible"
export type {
  CollapsibleApi,
  CollapsibleChangeOptions,
  CollapsibleController,
  CollapsibleOpenChangeReason,
  CollapsibleOptions,
  CollapsiblePanelProps,
  CollapsiblePanelState,
  CollapsiblePrimitive,
  CollapsibleState,
  CollapsibleTriggerProps,
  CollapsibleTriggerState,
} from "@ui-sdk/core/collapsible"

export { Collapsible }
