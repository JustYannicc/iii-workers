import type { RovingScope } from "../../foundation/focus/roving-scope"
import type { PrimitiveGeneric } from "../../foundation/kernel/primitive-types"
import type { SegmentedControlOptions } from "./segmented-control"

// What adapters pass on top: the toolbar the segmented control sits in, whose
// arrow keys and tab stop its items join.
type SegmentedControlInternalOptions<T extends string = string> =
  SegmentedControlOptions<T> & {
    toolbar?: () => RovingScope | undefined
  }

// The segmented control's types as functions of its value type `T`, so every
// renderer's `SegmentedControl` infers `T` from `value`, `defaultValue` or
// `onValueChange`.
interface SegmentedControlGeneric extends PrimitiveGeneric {
  T: string
  options: SegmentedControlInternalOptions<this["T"] & string>
}

export type { SegmentedControlGeneric, SegmentedControlInternalOptions }
