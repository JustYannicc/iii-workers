import { menu } from "@ui-sdk/core/menu"
import { createConnected, createParts } from "./create-parts"

import {
  menuArrow as coreMenuArrow,
  menuCheckable as coreMenuCheckable,
  menuContextTrigger as coreMenuContextTrigger,
  menuItemIcons as coreMenuItemIcons,
} from "@ui-sdk/core/renderer"

/**
 * A list of actions and options, opened from a button or a right-click. Its
 * `view` gets the parts: `trigger`, `content`, `viewport`, `item`, `group`,
 * `groupLabel`, `separator` and `shortcut`. `Menu.with(...)` adds the parts of
 * optional features, so a menu without them ships none of their code:
 * `menuContextTrigger` adds `contextTrigger`, `menuCheckable` adds
 * `checkboxItem`, `radioGroup`, `radioItem` and `itemIndicator`, and
 * `menuItemIcons` adds `itemIcon`, and `menuArrow` adds `arrow`. Render the
 * content while `present("content")`. A submenu is a `Menu` inside the
 * content, given the menu's `api` as its `parent`: its `trigger` is the item
 * that opens it. A group's label takes the group's `id` as its `group`, and a
 * radio item its radio group's `name`.
 * @experimental
 */
const Menu = /* @__PURE__ */ createParts(
  menu,
  {
    trigger: "button",
    content: "div",
    viewport: "div",
    item: "div",
    group: "div",
    "group-label": "div",
    separator: "div",
    shortcut: "span",
  },
  {
    ownKey: ["viewport"],
    optional: {
      "context-trigger": "div",
      "checkbox-item": "div",
      "radio-group": "div",
      "radio-item": "div",
      "item-indicator": "span",
      "item-icon": "span",
      arrow: "div",
    },
  }
)

/**
 * A trigger outside the menu, connected through the menu's `controller`.
 * Until the menu mounts, the trigger is a plain button.
 * @experimental
 */
const ConnectedMenu = /* @__PURE__ */ createConnected(menu, {
  trigger: { type: "button" },
})

/**
 * Adds the `checkboxItem`, `radioGroup`, `radioItem` and `itemIndicator` parts, through `Menu.with(menuCheckable)`.
 * @experimental
 */
const menuCheckable: typeof coreMenuCheckable = coreMenuCheckable

/**
 * Adds the `contextTrigger` part, which opens the menu on a right-click, through `Menu.with(menuContextTrigger)`.
 * @experimental
 */
const menuContextTrigger: typeof coreMenuContextTrigger = coreMenuContextTrigger

/**
 * Adds the `itemIcon` part, through `Menu.with(menuItemIcons)`.
 * @experimental
 */
const menuItemIcons: typeof coreMenuItemIcons = coreMenuItemIcons

/**
 * Adds the `arrow` part, which points at the trigger from the side the menu
 * landed on, through `Menu.with(menuArrow)`. It isn't present in a sheet.
 * @experimental
 */
const menuArrow: typeof coreMenuArrow = coreMenuArrow

export { createMenuController } from "@ui-sdk/core/menu"
export type {
  MenuActionDetails,
  MenuApi,
  MenuArrowState,
  MenuCheckboxItemProps,
  MenuCheckboxItemState,
  MenuCheckedChangeDetails,
  MenuCheckedChangeReason,
  MenuContentProps,
  MenuContentState,
  MenuContextTriggerProps,
  MenuContextTriggerState,
  MenuController,
  MenuData,
  MenuDataItem,
  MenuDismissReason,
  MenuFinalFocus,
  MenuItemIconProps,
  MenuItemIconState,
  MenuItemIndicatorProps,
  MenuItemIndicatorState,
  MenuItemProps,
  MenuItemState,
  MenuOpenChangeReason,
  MenuOpenOptions,
  MenuOptions,
  MenuPayloadChangeReason,
  MenuPrimitive,
  MenuRadioGroupProps,
  MenuRadioGroupState,
  MenuRadioItemProps,
  MenuRadioItemState,
  MenuSubTriggerProps,
  MenuTriggerProps,
  MenuTriggerState,
  MenuValueChangeDetails,
  MenuValueChangeReason,
} from "@ui-sdk/core/menu"

export {
  ConnectedMenu,
  Menu,
  menuArrow,
  menuCheckable,
  menuContextTrigger,
  menuItemIcons,
}
