import { carousel } from "@ui-sdk/core/carousel"
import { createConnected, createParts } from "./create-parts"

/**
 * A region of slides that scroll a page at a time. Name it with `aria-label`.
 * Its `view` gets the parts: `root`, `viewport`, `content`, `item`, `previous`, `next`, `indicatorGroup`, `indicator` and `playToggle`.
 * @experimental
 */
const Carousel = /* @__PURE__ */ createParts(carousel, {
  root: "div",
  viewport: "div",
  content: "div",
  item: "div",
  previous: "button",
  next: "button",
  "indicator-group": "div",
  indicator: "div",
  "play-toggle": "button",
})

/**
 * Controls outside the carousel, connected through its `controller`: the
 * `previous` and `next` buttons, the indicators and the play toggle. Until
 * the carousel mounts, they're plain elements.
 * @experimental
 */
const ConnectedCarousel = /* @__PURE__ */ createConnected(carousel, {
  previous: { type: "button" },
  next: { type: "button" },
  "indicator-group": {},
  indicator: { type: "button" },
  "play-toggle": { type: "button" },
})

export { createCarouselController } from "@ui-sdk/core/carousel"
export type {
  CarouselAlign,
  CarouselApi,
  CarouselContentState,
  CarouselControlProps,
  CarouselController,
  CarouselIndicatorGroupState,
  CarouselIndicatorProps,
  CarouselIndicatorState,
  CarouselItemState,
  CarouselNextState,
  CarouselOptions,
  CarouselOrientation,
  CarouselPageChangeReason,
  CarouselPageOptions,
  CarouselPlayToggleState,
  CarouselPlayingChangeReason,
  CarouselPlayingOptions,
  CarouselPreviousState,
  CarouselPrimitive,
  CarouselSlidesPerPage,
  CarouselState,
  CarouselStepState,
  CarouselViewportState,
} from "@ui-sdk/core/carousel"

export { Carousel, ConnectedCarousel }
