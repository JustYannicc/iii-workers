/**
 * A side of the anchor. `start` and `end` are logical: left and right, swapped in right-to-left
 * layouts. `inline-start` and `inline-end` are the same sides, as CSS logical values name them.
 * @stable
 */
type Side =
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "start"
  | "end"
  | "inline-start"
  | "inline-end"
/** A side on screen, after logical sides are resolved. */
type PhysicalSide = "top" | "bottom" | "left" | "right"

const isLogical = (side: Side) =>
  side === "start" ||
  side === "end" ||
  side === "inline-start" ||
  side === "inline-end"

// `start` and `end` on screen.
function physicalSide(side: Side, rtl = false) {
  if (side === "start" || side === "inline-start") {
    return rtl ? "right" : "left"
  }
  if (side === "end" || side === "inline-end") {
    return rtl ? "left" : "right"
  }
  return side
}

const opposite: Record<PhysicalSide, PhysicalSide> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
}

export { isLogical, opposite, physicalSide, type PhysicalSide, type Side }
