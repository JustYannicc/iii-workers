import { autocomplete } from "@ui-sdk/core/autocomplete"
import { createParts } from "./create-parts"

/**
 * A text field that suggests as you type. The text is the value. Renders no element of its own.
 * Its `view` gets the parts: `label`, `input`, `trigger`, `clear`, `content`, `viewport`, `header`, `list`, `item`, `itemText`, `itemIcon`, `group`, `groupLabel`, `separator`, `empty`, `status` and `arrow`.
 * @experimental
 */
const Autocomplete = /* @__PURE__ */ createParts(
  autocomplete,
  {
    label: "label",
    input: "input",
    trigger: "button",
    clear: "button",
    content: "div",
    viewport: "div",
    header: "div",
    list: "div",
    item: "div",
    "item-text": "span",
    "item-icon": "span",
    group: "div",
    "group-label": "div",
    separator: "div",
    empty: "div",
    status: "div",
    arrow: "div",
  },
  { ownKey: ["viewport"] }
)

export { createAutocompleteController } from "@ui-sdk/core/autocomplete"
export type {
  AutocompleteApi,
  AutocompleteArrowState,
  AutocompleteChangeOptions,
  AutocompleteClearProps,
  AutocompleteClearState,
  AutocompleteContentProps,
  AutocompleteContentState,
  AutocompleteController,
  AutocompleteDismissReason,
  AutocompleteEmptyState,
  AutocompleteInputState,
  AutocompleteItemIconProps,
  AutocompleteItemIconState,
  AutocompleteItemProps,
  AutocompleteItemState,
  AutocompleteItemTextState,
  AutocompleteOpenChangeReason,
  AutocompleteOptions,
  AutocompletePrimitive,
  AutocompleteStatusState,
  AutocompleteSubmitDetails,
  AutocompleteTriggerState,
  AutocompleteValueChangeDetails,
  AutocompleteValueChangeReason,
  ListAnnouncement,
  ListData,
  ListFilter,
  ListGroup,
  ListHighlightDetails,
  ListItem,
  ListSeparator,
  MatchSegment,
  SearchFilter,
} from "@ui-sdk/core/autocomplete"

export { Autocomplete }
