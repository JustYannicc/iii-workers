// What the kit holds: the free Dashboard Blocks and the shadcn components a page uses directly.
// The shadcn CLI adds everything they need besides. Add a free block here (never one of
// `@dashboardblocks-pro`), then `pnpm record` in this folder.

/** Free Dashboard Blocks, by name, from https://www.dashboardblocks.com/llms.txt. */
export const blocks = [
  "page-header-01",
  "settings-04",
  "forms-01",
  "forms-02",
  "states-03",
] as const;

/** shadcn components a page uses on its own, by name. */
export const components = ["badge", "button", "card", "switch"] as const;
