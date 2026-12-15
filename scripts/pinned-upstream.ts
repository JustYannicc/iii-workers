// Third-party code copied unchanged, which a test holds byte for byte to its source: ui-sdk's
// files to a public commit's blobs (packages/ui-sdk-effect/tests/pin.test.ts), and what the
// shadcn CLI writes from the free Dashboard Blocks and shadcn items
// (packages/console-blocks/regenerate/tests/generated.test.ts). The checks that judge how we
// write pass over what their authors wrote, and nothing more: `pnpm check:public` reads every
// line with every rule and the private list, and lets a rule's finding pass only when it is, whole,
// a word listed below for that rule and that file; and `pnpm lint:counts --since` reads an
// `oxlint-disable` there as its authors', given with their reason, not ours. A word that is new
// after an update fails the check until it is listed here.

import type { Exception } from "./public-rule.ts";

// Built from their parts, so this file holds none of the words for the check to find.
const address = (name: string, domain: string) => [name, domain].join("@");
const email = (name: string, domain: string): Exception => ({
  why: "email address",
  word: address(name, domain),
});
const internal = (name: string): Exception => ({
  why: "local network name",
  word: [name, "internal"].join("."),
});
const plan: Exception = {
  why: "a plan (private)",
  word: ["stacked", "on"].join(" "),
};

const PINNED_FOLDERS = [
  "packages/ui-sdk-effect/upstream/",
  "packages/console-blocks/src/generated/",
];

const core = "packages/ui-sdk-effect/upstream/packages/core/src/";
const blocks = "packages/console-blocks/";

/**
 * Each pinned file that holds words a `pnpm check:public` rule finds, with those words exactly:
 * the blocks' made-up addresses (in the registry items they are written from too), ui-sdk's
 * objects' `internal` properties, which read as local network names, and its changelog-like
 * comments about one change built on another, which read as a plan. A word passes only in the
 * file named here, only as the whole word that rule finds, and a test fails when one listed is
 * not found there.
 */
export const PINNED_EXCEPTIONS = {
  [`${blocks}registry-source/dashboardblocks/base/forms-01.json`]: [
    email("amara", "acme.com"),
  ],
  [`${blocks}registry-source/dashboardblocks/base/forms-02.json`]: [
    email("jonas", "northwind.io"),
    email("priya", "lumen.dev"),
    email("mateo", "fieldnote.co"),
  ],
  [`${blocks}src/generated/dashboardblocks/forms/forms-01.tsx`]: [
    email("amara", "acme.com"),
  ],
  [`${blocks}src/generated/dashboardblocks/forms/forms-02.tsx`]: [
    email("jonas", "northwind.io"),
    email("priya", "lumen.dev"),
    email("mateo", "fieldnote.co"),
  ],
  [`${core}components/autocomplete/autocomplete-api.ts`]: [internal("kit")],
  [`${core}components/checkbox/checkbox.ts`]: [internal("control")],
  [`${core}components/combobox/combobox-api.ts`]: [
    internal("kit"),
    internal("listControl"),
  ],
  [`${core}components/combobox/combobox-parts.ts`]: [internal("api")],
  [`${core}components/date-picker/date-picker-api.ts`]: [
    internal("calendar"),
    internal("kit"),
  ],
  [`${core}components/dialog/dialog-api.ts`]: [internal("popup")],
  [`${core}components/dialog/dialog-parts.ts`]: [internal("api")],
  [`${core}components/drawer/drawer-api.ts`]: [internal("dialog")],
  [`${core}components/input/input.ts`]: [internal("field")],
  [`${core}components/listbox/listbox-root-parts.ts`]: [internal("api")],
  [`${core}components/password-input/password-input.ts`]: [internal("text")],
  [`${core}components/popover/popover.ts`]: [internal("popup")],
  [`${core}components/rating/rating.ts`]: [internal("radio")],
  [`${core}components/resizable/resizable-api.ts`]: [internal("api")],
  [`${core}components/select/select-api.ts`]: [
    internal("kit"),
    internal("listControl"),
  ],
  [`${core}components/select/select-parts.ts`]: [internal("api")],
  [`${core}components/slider/slider-values.ts`]: [plan],
  [`${core}components/toast/toast-parts.ts`]: [internal("api")],
  [`${core}components/tooltip/tooltip.ts`]: [internal("popup")],
  [`${core}foundation/lists/listbox-parts.ts`]: [internal("api")],
  [`${core}foundation/lists/listbox-search.ts`]: [internal("api")],
  [`${core}foundation/lists/listbox-select-all.ts`]: [internal("api")],
  [`${core}foundation/popups/popup-slots.ts`]: [internal("api")],
  [`${core}foundation/popups/sheet-effects.ts`]: [plan],
  "packages/ui-sdk-effect/upstream/packages/effect/src/token-input.ts": [
    internal("api"),
  ],
} as const satisfies Readonly<Record<string, readonly Exception[]>>;

/** Whether `file`, by its path from the checkout's root, is pinned upstream code. */
export const isPinnedUpstream = (file: string): boolean =>
  PINNED_FOLDERS.some((folder) => file.startsWith(folder));

const BY_FILE = new Map<string, readonly Exception[]>(
  Object.entries(PINNED_EXCEPTIONS)
);

/** The words `file` may hold, by its path from the checkout's root: none unless it is listed. */
export const exceptionsIn = (file: string): readonly Exception[] =>
  BY_FILE.get(file) ?? [];
