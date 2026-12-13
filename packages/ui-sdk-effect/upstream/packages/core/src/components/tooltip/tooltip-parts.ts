import type { SlotFactory } from "../../foundation/kernel/primitive-types"
import type { PopupState } from "../../foundation/popups/create-popup"
import { popupArrow } from "../../foundation/popups/popup-slots"
import { shortcutSlot } from "../../foundation/shortcuts/shortcut-slot"
import type { TooltipApi } from "./tooltip"

type TooltipFeatureState = PopupState & {
  apple: boolean
  shortcut: string | undefined
}

const tooltipSlot: SlotFactory<TooltipFeatureState, TooltipApi> = (
  definition
) => definition

const tooltipArrow = /* @__PURE__ */ (() => ({
  slots: {
    arrow: popupArrow(tooltipSlot),
  },
}))()

const tooltipShortcut = /* @__PURE__ */ (() => ({
  slots: {
    // Without keys of its own, it shows the tooltip's shortcut, which names its
    // trigger before the tooltip wakes, and so writes its keys asleep too.
    shortcut: shortcutSlot(tooltipSlot, (state) => state.shortcut),
  },
}))()

export { tooltipArrow, tooltipShortcut }
