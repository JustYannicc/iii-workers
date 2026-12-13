import { pagination } from "@ui-sdk/core/pagination"
import { createParts } from "./create-parts"

/**
 * A navigation landmark around the page links. Name it with `aria-label`.
 * Its `view` gets the parts: `root`, `list`, `item`, `link`, `previous`, `next`, `first`, `last` and `ellipsis`.
 * @experimental
 */
const Pagination = /* @__PURE__ */ createParts(
  pagination,
  {
    root: "div",
    list: "ul",
    item: "li",
    link: "a",
    previous: "button",
    next: "button",
    first: "button",
    last: "button",
    ellipsis: "span",
  },
  // Each link is its own part, keyed by its page.
  { keyBy: { link: "page" } }
)

export {
  createPaginationController,
  paginationRange,
} from "@ui-sdk/core/pagination"
export type {
  PaginationChangeOptions,
  PaginationController,
  PaginationLinkProps,
  PaginationLinkState,
  PaginationOptions,
  PaginationPageChangeReason,
  PaginationPrimitive,
  PaginationRangeItem,
  PaginationRangeOptions,
  PaginationState,
  PaginationStepState,
} from "@ui-sdk/core/pagination"

export { Pagination }
