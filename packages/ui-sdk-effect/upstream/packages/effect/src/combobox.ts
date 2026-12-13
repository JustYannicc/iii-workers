import type { PrimitiveInstance } from "@ui-sdk/core"
import { combobox } from "@ui-sdk/core/combobox"
import { createParts } from "./create-parts"

import {
  comboboxArrow,
  comboboxChips as coreComboboxChips,
  comboboxClear,
  comboboxCreate as coreComboboxCreate,
  comboboxEmpty,
  comboboxItemIcons as coreComboboxItemIcons,
  comboboxItemIndicator,
  comboboxItemText,
  comboboxSelectAll as coreComboboxSelectAll,
  comboboxStatus,
  comboboxTrigger,
  comboboxValue,
} from "@ui-sdk/core/renderer"

// A chip's key: its value's, since a value may be an object.
const chipKey = (props: Record<string, unknown>, instance: PrimitiveInstance) =>
  (
    instance.api as { internal: { keyOf: (value: unknown) => string } }
  ).internal.keyOf(props.value)

/**
 * A text input that filters a list as you type, to select one item, or several with `multiple`.
 * Its `view` gets the parts: `root`, `label`, `input`, `trigger`, `content`, `viewport`, `header`, `list`, `item`, `itemText`, `itemIndicator`, `group`, `groupLabel`, `separator`, `empty`, `status`, `clear`, `value`, `arrow`, `formInput` and `valueInput`.
 * `Combobox.with(...)` adds the parts of optional features, so a combobox
 * without them ships none of their code: `comboboxChips` adds `chips`, `chip`,
 * `chipRemove` and `chipsOverflow`, `comboboxCreate` adds `create`,
 * `comboboxItemIcons` adds `itemIcon` and `valueIcon`, and `comboboxSelectAll`
 * adds `selectAll`.
 * @experimental
 */
const Combobox = /* @__PURE__ */ createParts(
  combobox,
  {
    root: "div",
    label: "label",
    input: "input",
    trigger: "button",
    content: "div",
    viewport: "div",
    header: "div",
    list: "div",
    item: "div",
    "item-text": "span",
    "item-indicator": "span",
    group: "div",
    "group-label": "div",
    separator: "div",
    empty: "div",
    status: "div",
    clear: "button",
    value: "span",
    arrow: "div",
    "form-input": "input",
    "value-input": "input",
  },
  {
    // A chip, and its remove button, keyed by its value's key, since a value
    // may be an object.
    keyBy: { chip: chipKey, "chip-remove": chipKey },
    ownKey: ["viewport"],
    // These parts load the first time one renders.
    features: [
      comboboxArrow,
      comboboxClear,
      comboboxEmpty,
      comboboxItemIndicator,
      comboboxItemText,
      comboboxStatus,
      comboboxTrigger,
      comboboxValue,
    ],
    optional: {
      chips: "div",
      chip: "span",
      "chip-remove": "button",
      "chips-overflow": "span",
      create: "div",
      "item-icon": "span",
      "value-icon": "span",
      "select-all": "div",
    },
  }
)

/**
 * Adds the `chips`, `chip`, `chipRemove` and `chipsOverflow` parts, through `Combobox.with(comboboxChips)`.
 * @experimental
 */
const comboboxChips: typeof coreComboboxChips = coreComboboxChips

/**
 * Adds the `create` part, which offers the typed text as a new item, through `Combobox.with(comboboxCreate)`.
 * @experimental
 */
const comboboxCreate: typeof coreComboboxCreate = coreComboboxCreate

/**
 * Adds the `itemIcon` and `valueIcon` parts, through `Combobox.with(comboboxItemIcons)`.
 * @experimental
 */
const comboboxItemIcons: typeof coreComboboxItemIcons = coreComboboxItemIcons

/**
 * Adds the `selectAll` part, through `Combobox.with(comboboxSelectAll)`.
 * @experimental
 */
const comboboxSelectAll: typeof coreComboboxSelectAll = coreComboboxSelectAll

export { createComboboxController } from "@ui-sdk/core/combobox"
export type {
  ComboboxApi,
  ComboboxArrowState,
  ComboboxChangeOptions,
  ComboboxChipProps,
  ComboboxChipState,
  ComboboxChipsOverflowState,
  ComboboxClearProps,
  ComboboxClearState,
  ComboboxContentProps,
  ComboboxContentState,
  ComboboxController,
  ComboboxCreateProps,
  ComboboxCreateState,
  ComboboxDismissReason,
  ComboboxEmptyState,
  ComboboxInputState,
  ComboboxItemIconProps,
  ComboboxItemIconState,
  ComboboxItemIndicatorProps,
  ComboboxItemIndicatorState,
  ComboboxItemProps,
  ComboboxItemState,
  ComboboxItemTextState,
  ComboboxOpenChangeReason,
  ComboboxOptions,
  ComboboxPrimitive,
  ComboboxSharedOptions,
  ComboboxQueryChangeReason,
  ComboboxSelectAllState,
  ComboboxStatusState,
  ComboboxTriggerState,
  ComboboxValue,
  ComboboxValueChangeReason,
  ComboboxValueProps,
  ComboboxValueState,
  ListAnnouncement,
  ListData,
  ListFilter,
  ListGroup,
  ListHighlightDetails,
  ListItem,
  ListSeparator,
  MatchSegment,
} from "@ui-sdk/core/combobox"

export {
  Combobox,
  comboboxChips,
  comboboxCreate,
  comboboxItemIcons,
  comboboxSelectAll,
}
export { formInputs } from "./form-inputs"
