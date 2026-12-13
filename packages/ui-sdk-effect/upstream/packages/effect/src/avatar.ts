import { avatar } from "@ui-sdk/core/avatar"
import { createParts } from "./create-parts"

/**
 * The root: a box for the image and its fallback.
 * Its `view` gets the parts: `root`, `image` and `fallback`.
 * @experimental
 */
const Avatar = /* @__PURE__ */ createParts(avatar, {
  root: "span",
  image: "img",
  fallback: "span",
})

export type {
  AvatarFallbackProps,
  AvatarLoadingStatus,
  AvatarLoadingStatusChangeReason,
  AvatarOptions,
  AvatarPrimitive,
  AvatarState,
} from "@ui-sdk/core/avatar"

export { Avatar }
