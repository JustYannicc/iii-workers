import { rating } from "@ui-sdk/core/rating"
import { createParts } from "./create-parts"

/**
 * A score picked from a row of stars, a radio per star or half star, with a
 * preview while a pointer moves over them. Render the `item` part once per
 * star.
 * Its `view` gets the parts: `root`, `item`, `radio` and `input`.
 * @experimental
 */
const Rating = /* @__PURE__ */ createParts(rating, {
  root: "div",
  item: "span",
  radio: "input",
  input: "input",
})

export { createRatingController } from "@ui-sdk/core/rating"
export type {
  RatingApi,
  RatingChangeOptions,
  RatingController,
  RatingItemProps,
  RatingItemState,
  RatingOptions,
  RatingPrimitive,
  RatingState,
  RatingValueChangeReason,
} from "@ui-sdk/core/rating"

export { Rating }
