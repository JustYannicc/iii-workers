import type { Layer } from "../platform/layers"
import type { Sheet } from "./sheet"

/** Open sheets by their popup layer, so a sheet opened from inside another stacks on it. */
const sheetLayers = new WeakMap<Layer, () => Sheet | undefined>()

/** The sheet of the nearest layer above `layer` that has one. */
function parentSheet(layer: Layer) {
  for (let up = layer.parent; up; up = up.parent) {
    const sheet = sheetLayers.get(up)
    if (sheet) {
      return sheet
    }
  }
}

export { parentSheet, sheetLayers }
