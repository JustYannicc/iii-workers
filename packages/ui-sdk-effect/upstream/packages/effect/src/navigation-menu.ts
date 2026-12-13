import { navigationMenu } from "@ui-sdk/core/navigation-menu"
import { createParts } from "./create-parts"

/**
 * Site navigation whose triggers open content panels. Its `root` part goes on a
 * <nav> landmark.
 * Its `view` gets the parts: `root`, `list`, `item`, `trigger`, `content`, `link`, `linkIcon`, `viewport` and `indicator`.
 * @experimental
 */
const NavigationMenu = /* @__PURE__ */ createParts(navigationMenu, {
  root: "div",
  list: "ul",
  item: "li",
  trigger: "button",
  content: "div",
  link: "a",
  "link-icon": "span",
  viewport: "div",
  indicator: "div",
})

export { createNavigationMenuController } from "@ui-sdk/core/navigation-menu"
export type {
  NavigationMenuApi,
  NavigationMenuChangeOptions,
  NavigationMenuContentProps,
  NavigationMenuContentState,
  NavigationMenuController,
  NavigationMenuIndicatorProps,
  NavigationMenuIndicatorState,
  NavigationMenuItemProps,
  NavigationMenuItemState,
  NavigationMenuLinkIconProps,
  NavigationMenuLinkIconState,
  NavigationMenuLinkProps,
  NavigationMenuLinkState,
  NavigationMenuListState,
  NavigationMenuMotion,
  NavigationMenuOptions,
  NavigationMenuOrientation,
  NavigationMenuPrimitive,
  NavigationMenuState,
  NavigationMenuTriggerProps,
  NavigationMenuTriggerState,
  NavigationMenuValueChangeReason,
  NavigationMenuViewportProps,
  NavigationMenuViewportState,
} from "@ui-sdk/core/navigation-menu"

export { NavigationMenu }
