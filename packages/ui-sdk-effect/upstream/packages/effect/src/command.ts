import { command } from "@ui-sdk/core/command"
import { createParts } from "./create-parts"

/**
 * A search field over an always-open list of commands. Renders a `div` around them.
 * Its `view` gets the parts: `root`, `input`, `list`, `item`, `itemText`, `itemIcon`, `group`, `groupLabel`, `separator`, `empty`, `status`, `page` and `shortcut`.
 * @experimental
 */
const Command = /* @__PURE__ */ createParts(command, {
  root: "div",
  input: "input",
  list: "div",
  item: "div",
  "item-text": "span",
  "item-icon": "span",
  group: "div",
  "group-label": "div",
  separator: "div",
  empty: "div",
  status: "div",
  page: "div",
  shortcut: "span",
})

export { createCommandController } from "@ui-sdk/core/command"
export type {
  CommandActionDetails,
  CommandApi,
  CommandChangeOptions,
  CommandController,
  CommandData,
  CommandDataGroup,
  CommandDataItem,
  CommandEmptyState,
  CommandInputState,
  CommandItemIconProps,
  CommandItemIconState,
  CommandItemProps,
  CommandItemState,
  CommandItemTextState,
  CommandListState,
  CommandOptions,
  CommandPageProps,
  CommandPagesChangeReason,
  CommandPrimitive,
  CommandQueryChangeReason,
  CommandState,
  CommandShortcutProps,
  CommandShortcutState,
  CommandStatusState,
  CommandValueChangeDetails,
  CommandValueChangeReason,
  ListAnnouncement,
  ListFilter,
  ListSeparator,
  MatchSegment,
  SearchFilter,
} from "@ui-sdk/core/command"

export { Command }
