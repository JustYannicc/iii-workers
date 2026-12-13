import { tree } from "@ui-sdk/core/tree"
import { createParts } from "./create-parts"

/**
 * A tree of items that expand and collapse, with one tab stop and arrow keys between its items.
 * Its `view` gets the parts: `root`, `item`, `label`, `indicator`, `checkbox` and `group`.
 * @experimental
 */
const Tree = /* @__PURE__ */ createParts(tree, {
  root: "div",
  item: "div",
  label: "span",
  indicator: "span",
  checkbox: "span",
  group: "div",
})

export {
  createTreeController,
  toggleTreeChecked,
  treeCheckedStates,
  treeFromPaths,
  visibleTreeRows,
} from "@ui-sdk/core/tree"
export type {
  ListHighlightDetails,
  TreeActionDetails,
  TreeAnnouncement,
  TreeApi,
  TreeChangeOptions,
  TreeCheckStrategy,
  TreeCheckedChangeReason,
  TreeCheckedState,
  TreeCollection,
  TreeCollectionNode,
  TreeController,
  TreeExpandedChangeReason,
  TreeGroupProps,
  TreeGroupState,
  TreeItemData,
  TreeItemPartProps,
  TreeItemProps,
  TreeItemState,
  TreeOptions,
  TreePrimitive,
  TreeState,
  TreeRow,
  TreeMode,
  TreeValue,
  TreeValueChangeReason,
} from "@ui-sdk/core/tree"

export { Tree }
