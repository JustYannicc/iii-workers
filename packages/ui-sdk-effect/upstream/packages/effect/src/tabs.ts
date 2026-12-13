import { tabs } from "@ui-sdk/core/tabs"
import { tabsIndicator, tabsItemIcons } from "@ui-sdk/core/renderer"
import { createParts } from "./create-parts"

/**
 * Layered sections of content, one shown at a time. Its `view` gets the parts:
 * `root`, `list`, `tab`, `tabIcon`, `indicator` and `panel`.
 * @experimental
 */
const Tabs = /* @__PURE__ */ createParts(
  tabs,
  {
    root: "div",
    list: "div",
    tab: "button",
    "tab-icon": "span",
    indicator: "span",
    panel: "div",
  },
  // The icon and indicator load the first time one renders.
  { features: [tabsIndicator, tabsItemIcons] }
)

export { createTabsController } from "@ui-sdk/core/tabs"
export type {
  TabsApi,
  TabsChangeOptions,
  TabsController,
  TabsDirection,
  TabsIndicatorProps,
  TabsIndicatorState,
  TabsListState,
  TabsOptions,
  TabsOrientation,
  TabsPanelProps,
  TabsPanelState,
  TabsPrimitive,
  TabsState,
  TabsTabIconProps,
  TabsTabIconState,
  TabsTabProps,
  TabsTabState,
  TabsValueChangeReason,
} from "@ui-sdk/core/tabs"

export { Tabs }
