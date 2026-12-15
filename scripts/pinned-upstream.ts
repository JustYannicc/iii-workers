// Third-party code copied unchanged, which a test holds byte for byte to its source: ui-sdk's
// files to a public commit's blobs (packages/ui-sdk-effect/tests/pin.test.ts), and what the
// shadcn CLI writes from the free Dashboard Blocks and shadcn items
// (packages/console-blocks/regenerate/tests/generated.test.ts). The checks that judge how we
// write pass over what their authors wrote, and nothing more: `pnpm check:public` takes out of
// each line the exact words of their own that trip one of its rules, listed here, and reads the
// rest with every rule and the private list; and `pnpm lint:counts --since` reads an
// `oxlint-disable` there as its authors', given with their reason, not ours. A word that is new
// after an update fails the check until it is listed here.

// Built from their parts, so this file holds none of the words for the check to find.
const address = (name: string, domain: string) => [name, domain].join("@");
const internal = (name: string) => [name, "internal"].join(".");

/** The made-up addresses of the blocks' example data. */
export const BLOCKS_EXAMPLE_ADDRESSES: readonly string[] = [
  address("amara", "acme.com"),
  address("jonas", "northwind.io"),
  address("mateo", "fieldnote.co"),
  address("priya", "lumen.dev"),
];

const PINNED = [
  {
    folder: "packages/ui-sdk-effect/upstream/",
    // Objects' `internal` properties, which read as local network names, and a changelog's
    // words about one change built on another, which read as a plan.
    own: [
      ...[
        "api",
        "calendar",
        "control",
        "dialog",
        "field",
        "kit",
        "listControl",
        "popup",
        "radio",
        "text",
      ].map(internal),
      ["stacked", "on"].join(" "),
    ],
  },
  {
    folder: "packages/console-blocks/src/generated/",
    own: BLOCKS_EXAMPLE_ADDRESSES,
  },
];

/** Whether `file`, by its path from the checkout's root, is pinned upstream code. */
export const isPinnedUpstream = (file: string): boolean =>
  PINNED.some(({ folder }) => file.startsWith(folder));

/** The words of its own that `file`'s folder lists. */
export const ownWordsIn = (file: string): readonly string[] =>
  PINNED.find(({ folder }) => file.startsWith(folder))?.own ?? [];
