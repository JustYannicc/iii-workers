import { colorPicker } from "@ui-sdk/core/color-picker"
import { createParts } from "./create-parts"

/**
 * Picks a color from an area, sliders, swatches and inputs. Its `hiddenInput`
 * part is what the form submits.
 * Its `view` gets the parts: `root`, `area`, `areaThumb`, `areaCanvas`, `slider`, `sliderThumb`, `input`, `channelInput`, `swatch`, `eyeDropper`, `swatches`, `swatchItem` and `hiddenInput`.
 * @experimental
 */
const ColorPicker = /* @__PURE__ */ createParts(colorPicker, {
  root: "div",
  area: "div",
  "area-thumb": "div",
  "area-canvas": "canvas",
  slider: "div",
  "slider-thumb": "div",
  input: "input",
  "channel-input": "input",
  swatch: "div",
  "eye-dropper": "button",
  swatches: "div",
  "swatch-item": "button",
  "hidden-input": "input",
})

export { createColorPickerController } from "@ui-sdk/core/color-picker"
export type {
  Color,
  ColorChannel,
  ColorFormat,
  ColorGamut,
  ColorPickerApi,
  ColorPickerAreaProps,
  ColorPickerChangeOptions,
  ColorPickerChannelInputProps,
  ColorPickerController,
  ColorPickerOptions,
  ColorPickerPrimitive,
  ColorPickerSliderProps,
  ColorPickerSliderState,
  ColorPickerSpace,
  ColorPickerState,
  ColorPickerSwatchItemProps,
  ColorPickerSwatchItemState,
  ColorPickerValueChangeDetails,
  ColorPickerValueChangeReason,
  ColorPickerValueCommitDetails,
} from "@ui-sdk/core/color-picker"

export { ColorPicker }
