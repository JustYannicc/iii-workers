import { menubar } from "@ui-sdk/core/menubar"
import { createParts } from "./create-parts"

/**
 * A row of menus, like a desktop app's: one tab stop, arrow keys between the
 * triggers and between open menus. Each `Menu` inside joins it.
 * Its `view` gets the parts: `root`.
 * @experimental
 */
const Menubar = /* @__PURE__ */ createParts(menubar, {
  root: "div",
})

export { createMenubarController } from "@ui-sdk/core/menubar"
export type {
  MenubarApi,
  MenubarController,
  MenubarMember,
  MenubarOptions,
  MenubarOrientation,
  MenubarPrimitive,
  MenubarState,
} from "@ui-sdk/core/menubar"

export { Menubar }
