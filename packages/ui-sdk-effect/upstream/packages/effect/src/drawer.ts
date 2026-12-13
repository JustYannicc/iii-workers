import { drawer } from "@ui-sdk/core/drawer"
import { createConnected, createParts } from "./create-parts"

/**
 * A dialog presented as a sheet that slides in from an edge.
 * Its `view` gets the parts: `trigger`, `title`, `description`, `close`, `shortcut`, `backdrop`, `viewport`, `content`, `handle` and `outlet`.
 * @experimental
 */
const Drawer = /* @__PURE__ */ createParts(
  drawer,
  {
    trigger: "button",
    title: "h2",
    description: "p",
    close: "button",
    shortcut: "kbd",
    backdrop: "div",
    viewport: "div",
    content: "div",
    handle: "button",
    outlet: "div",
  },
  { ownKey: ["viewport"] }
)

/**
 * A trigger and an outlet outside the drawer, and the shortcut inside it,
 * connected through the drawer's `controller`. Until the drawer mounts, the
 * trigger is a plain button.
 * @experimental
 */
const ConnectedDrawer = /* @__PURE__ */ createConnected(drawer, {
  trigger: { type: "button" },
  shortcut: {},
  outlet: {},
})

export { createDrawerController, sheetPhysics } from "@ui-sdk/core/drawer"
export type {
  DrawerApi,
  DrawerBackdropState,
  DrawerContentProps,
  DrawerContentState,
  DrawerController,
  DrawerDismissAttemptDetails,
  DrawerDismissReason,
  DrawerDriver,
  DrawerHandleState,
  DrawerKeyframes,
  DrawerOpenChangeReason,
  DrawerOptions,
  DrawerOutletProps,
  DrawerOutletState,
  DrawerPayloadChangeReason,
  DrawerPrimitive,
  DrawerSide,
  DrawerSnapPointChangeReason,
  DrawerTriggerProps,
  SheetPhysics,
  SnapPoint,
} from "@ui-sdk/core/drawer"

export { ConnectedDrawer, Drawer }
