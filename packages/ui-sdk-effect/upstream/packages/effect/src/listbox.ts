import { listbox } from "@ui-sdk/core/listbox"
import { createParts } from "./create-parts"

/**
 * An always-visible list to choose one option from, or several with `multiple`.
 * Its `view` gets the parts: `root`, `item`, `itemIndicator`, `itemIcon`, `group`, `groupLabel`, `separator`, `formInput` and `valueInput`.
 * @experimental
 */
const Listbox = /* @__PURE__ */ createParts(listbox, {
  root: "div",
  item: "div",
  "item-indicator": "span",
  "item-icon": "span",
  group: "div",
  "group-label": "div",
  separator: "div",
  "form-input": "input",
  "value-input": "input",
})

export { createListboxController } from "@ui-sdk/core/listbox"
export type {
  ListData,
  ListGroup,
  ListHighlightDetails,
  ListItem,
  ListSeparator,
  ListboxApi,
  ListboxChangeOptions,
  ListboxController,
  ListboxItemIconProps,
  ListboxItemIconState,
  ListboxItemIndicatorProps,
  ListboxItemIndicatorState,
  ListboxItemProps,
  ListboxItemState,
  ListboxOptions,
  ListboxPrimitive,
  ListboxSharedOptions,
  ListboxState,
  ListboxValue,
  ListboxValueChangeReason,
} from "@ui-sdk/core/listbox"

export { Listbox }
export { formInputs } from "./form-inputs"
