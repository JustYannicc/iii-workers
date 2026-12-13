import { accordion } from "@ui-sdk/core/accordion"
import { createParts } from "./create-parts"

/**
 * A stack of items that each open a section of content. One item is open at a time unless `multiple` is set.
 * Its `view` gets the parts: `root`, `item`, `header`, `trigger` and `panel`.
 * @experimental
 */
const Accordion = /* @__PURE__ */ createParts(accordion, {
  root: "div",
  item: "div",
  header: "h3",
  trigger: "button",
  panel: "div",
})

export { createAccordionController } from "@ui-sdk/core/accordion"
export type {
  AccordionApi,
  AccordionChangeOptions,
  AccordionController,
  AccordionHeaderProps,
  AccordionHeaderState,
  AccordionItemProps,
  AccordionItemState,
  AccordionOptions,
  AccordionPanelProps,
  AccordionPanelState,
  AccordionPrimitive,
  AccordionState,
  AccordionTriggerProps,
  AccordionTriggerState,
  AccordionValueChangeReason,
} from "@ui-sdk/core/accordion"

export { Accordion }
