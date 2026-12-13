import { imageCropper } from "@ui-sdk/core/image-cropper"
import { createParts } from "./create-parts"

/**
 * Crops an image to a selection that moves, resizes, zooms and rotates, busy
 * until the image loads. The `crop` option and `onCropChange` control it.
 * Its `view` gets the parts: `root`, `viewport`, `image`, `selection`, `grid`, `handle`, `zoom`, `rotate` and `flip`.
 * @experimental
 */
const ImageCropper = /* @__PURE__ */ createParts(
  imageCropper,
  {
    root: "div",
    viewport: "div",
    image: "img",
    selection: "div",
    grid: "div",
    handle: "div",
    zoom: "input",
    rotate: "button",
    flip: "button",
  },
  { keyBy: { handle: "position", flip: "direction" } }
)

export { createImageCropperController } from "@ui-sdk/core/image-cropper"
export type {
  ImageCrop,
  ImageCropperApi,
  ImageCropperChangeOptions,
  ImageCropperController,
  ImageCropperCropChangeDetails,
  ImageCropperCropChangeReason,
  ImageCropperCropCommitDetails,
  ImageCropperFlipDirection,
  ImageCropperFlipProps,
  ImageCropperHandlePosition,
  ImageCropperHandleProps,
  ImageCropperHandleState,
  ImageCropperMode,
  ImageCropperOptions,
  ImageCropperPrimitive,
  ImageCropperShape,
  ImageCropperState,
  ImageRotation,
} from "@ui-sdk/core/image-cropper"

export { ImageCropper }
