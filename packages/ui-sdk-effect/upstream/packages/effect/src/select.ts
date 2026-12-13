import { select } from "@ui-sdk/core/select"
import { createConnected, createParts } from "./create-parts"

import {
  selectArrow,
  selectClear,
  selectEmpty,
  selectItemIcons as coreSelectItemIcons,
  selectItemIndicator,
  selectItemText,
  selectSearch,
  selectSelectAll as coreSelectSelectAll,
  selectStatus,
} from "@ui-sdk/core/renderer"

/**
 * Picks one value, or several with `multiple`, from a list in a popup.
 * Its `view` gets the parts: `root`, `label`, `trigger`, `value`, `content`, `viewport`, `list`, `input`, `item`, `itemText`, `itemIndicator`, `group`, `groupLabel`, `separator`, `empty`, `status`, `clear`, `arrow`, `scrollUpArrow`, `scrollDownArrow`, `formInput` and `valueInput`.
 * `Select.with(...)` adds the parts of optional features, so a select
 * without them ships none of their code: `selectItemIcons` adds `itemIcon`
 * and `valueIcon`, and `selectSelectAll` adds `selectAll`.
 * @experimental
 */
const Select = /* @__PURE__ */ createParts(
  select,
  {
    root: "div",
    label: "div",
    trigger: "button",
    value: "span",
    content: "div",
    viewport: "div",
    list: "div",
    input: "input",
    item: "div",
    "item-text": "span",
    "item-indicator": "span",
    group: "div",
    "group-label": "div",
    separator: "div",
    empty: "div",
    status: "div",
    clear: "button",
    arrow: "div",
    "scroll-up-arrow": "div",
    "scroll-down-arrow": "div",
    "form-input": "input",
    "value-input": "input",
  },
  {
    ownKey: ["viewport"],
    // These parts load the first time one renders.
    features: [
      selectArrow,
      selectClear,
      selectEmpty,
      selectItemIndicator,
      selectItemText,
      selectSearch,
      selectStatus,
    ],
    optional: {
      "item-icon": "span",
      "value-icon": "span",
      "select-all": "div",
    },
  }
)

/**
 * A trigger outside the select, and the value inside it, connected
 * through the select's `controller`. Until the select mounts, the trigger is a plain button that shows the placeholder.
 * @experimental
 */
const ConnectedSelect = /* @__PURE__ */ createConnected(select, {
  trigger: { type: "button" },
  value: {},
})

/**
 * Adds the `itemIcon` and `valueIcon` parts, through `Select.with(selectItemIcons)`.
 * @experimental
 */
const selectItemIcons: typeof coreSelectItemIcons = coreSelectItemIcons

/**
 * Adds the `selectAll` part, through `Select.with(selectSelectAll)`.
 * @experimental
 */
const selectSelectAll: typeof coreSelectSelectAll = coreSelectSelectAll

export { createSelectController } from "@ui-sdk/core/select"
export type {
  ListAnnouncement,
  ListData,
  ListFilter,
  ListGroup,
  ListHighlightDetails,
  ListItem,
  ListSeparator,
  MatchSegment,
  SelectApi,
  SelectArrowState,
  SelectChangeOptions,
  SelectClearProps,
  SelectClearState,
  SelectContentProps,
  SelectContentState,
  SelectController,
  SelectDismissReason,
  SelectEmptyState,
  SelectInputState,
  SelectItemIconProps,
  SelectItemIconState,
  SelectItemIndicatorProps,
  SelectItemIndicatorState,
  SelectItemProps,
  SelectItemState,
  SelectItemTextState,
  SelectOpenChangeReason,
  SelectOptions,
  SelectPrimitive,
  SelectSharedOptions,
  SelectQueryChangeReason,
  SelectSelectAllState,
  SelectStatusState,
  SelectTriggerProps,
  SelectTriggerState,
  SelectValue,
  SelectValueChangeReason,
  SelectValueProps,
  SelectValueState,
} from "@ui-sdk/core/select"

export { ConnectedSelect, Select, selectItemIcons, selectSelectAll }
export { formInputs } from "./form-inputs"
