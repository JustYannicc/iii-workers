// Which files `pnpm check:public` reads, without reading any: kept apart from the check so a test
// can ask it without running the check.
import { BLOCKS_EXAMPLE_ADDRESSES, ownWordsIn } from "./pinned-upstream.ts";

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);

// The registry items the free blocks are written from, pinned upstream too (pinned-upstream.ts
// says why): the items alone, since anything else in their folder (its licence notice) is ours.
// Their example data, as in the blocks, holds made-up email addresses.
const pinnedItems = /^packages\/console-blocks\/registry-source\/.+\.json$/u;

/** A file the check reads, by its path from the checkout's root: any but the lockfile. */
export const checked = (file: string): boolean =>
  file !== "" && !skipped.has(file);

/**
 * The exact words of its own that third-party code a test holds to its source may hold, taken out
 * of each of its lines before every rule and the private list read the rest; none for any other
 * file.
 */
export const ownWords = (file: string): readonly string[] =>
  pinnedItems.test(file) ? BLOCKS_EXAMPLE_ADDRESSES : ownWordsIn(file);
