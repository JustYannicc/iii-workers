import { tooltip } from "@ui-sdk/core/tooltip"
import { tooltipArrow, tooltipShortcut } from "@ui-sdk/core/renderer"
import { createConnected, createParts } from "./create-parts"

/**
 * A short label or hint that appears when the pointer rests on its trigger or keyboard focus reaches it.
 * Its `view` gets the parts: `trigger`, `content`, `arrow` and `shortcut`.
 * @experimental
 */
const Tooltip = /* @__PURE__ */ createParts(
  tooltip,
  {
    trigger: "button",
    content: "div",
    arrow: "div",
    shortcut: "kbd",
  },
  // On another component's trigger, like a popover's, the trigger keeps that
  // part's `data-slot`.
  {
    yieldTo: { trigger: ["data-slot"] },
    // The arrow and shortcut load the first time one renders.
    features: [tooltipArrow, tooltipShortcut],
  }
)

/**
 * A trigger outside the tooltip, and the shortcut inside it, connected
 * through the tooltip's `controller`. Until the tooltip mounts, the trigger is a plain button.
 * @experimental
 */
const ConnectedTooltip = /* @__PURE__ */ createConnected(
  tooltip,
  { trigger: { type: "button" }, shortcut: {} },
  { features: [tooltipShortcut] }
)

export { createTooltipController } from "@ui-sdk/core/tooltip"
export type {
  TooltipApi,
  TooltipArrowState,
  TooltipContentProps,
  TooltipContentState,
  TooltipController,
  TooltipOpenChangeReason,
  TooltipOptions,
  TooltipPayloadChangeReason,
  TooltipPrimitive,
  TooltipShortcutProps,
  TooltipShortcutState,
  TooltipTriggerProps,
  TooltipTriggerState,
} from "@ui-sdk/core/tooltip"

export { ConnectedTooltip, Tooltip }
