import { toggle, toggleGroup } from "@ui-sdk/core/toggle"
import { createParts } from "./create-parts"

/**
 * A button that stays pressed. Inside a ToggleGroup, the group decides whether it's pressed.
 * Its `view` gets the parts: `root` and `icon`.
 * @experimental
 */
const Toggle = /* @__PURE__ */ createParts(toggle, {
  root: "button",
  icon: "span",
})

/**
 * Toggles that share one value, with one tab stop and arrow keys between them.
 * Its `view` gets the parts: `group`.
 * @experimental
 */
const ToggleGroup = /* @__PURE__ */ createParts(
  toggleGroup,
  {
    group: "div",
  },
  { name: "ToggleGroup" }
)

export {
  createToggleController,
  createToggleGroupController,
} from "@ui-sdk/core/toggle"
export type {
  ToggleApi,
  ToggleChangeOptions,
  ToggleController,
  ToggleGroupApi,
  ToggleGroupChangeOptions,
  ToggleGroupController,
  ToggleGroupOptions,
  ToggleGroupOrientation,
  ToggleGroupPrimitive,
  ToggleGroupState,
  ToggleGroupValueChangeReason,
  ToggleIconProps,
  ToggleIconState,
  ToggleOptions,
  TogglePressedChangeReason,
  TogglePrimitive,
  ToggleState,
} from "@ui-sdk/core/toggle"

export { Toggle, ToggleGroup }
