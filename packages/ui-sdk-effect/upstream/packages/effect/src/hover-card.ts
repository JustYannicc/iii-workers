import { hoverCard } from "@ui-sdk/core/hover-card"
import { createConnected, createParts } from "./create-parts"

/**
 * A preview of what a link points to, shown when the pointer rests on the link or keyboard focus stays on it.
 * Its `view` gets the parts: `trigger`, `content` and `arrow`.
 * @experimental
 */
const HoverCard = /* @__PURE__ */ createParts(hoverCard, {
  trigger: "button",
  content: "div",
  arrow: "div",
})

/**
 * A trigger outside the card, connected through the card's `controller`. Until the card mounts, the trigger is a plain link.
 * @experimental
 */
const ConnectedHoverCard = /* @__PURE__ */ createConnected(hoverCard, {
  trigger: {},
})

export { createHoverCardController } from "@ui-sdk/core/hover-card"
export type {
  HoverCardApi,
  HoverCardArrowState,
  HoverCardContentProps,
  HoverCardContentState,
  HoverCardController,
  HoverCardOpenChangeReason,
  HoverCardOptions,
  HoverCardPayloadChangeReason,
  HoverCardPrimitive,
  HoverCardTriggerProps,
  HoverCardTriggerState,
} from "@ui-sdk/core/hover-card"

export { ConnectedHoverCard, HoverCard }
