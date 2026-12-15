// Which files `pnpm check:public` reads, without reading any: kept apart from the check so a test
// can ask it without running the check.
import { exceptionsIn } from "./pinned-upstream.ts";
import type { Exception } from "./public-rule.ts";

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);

/** A file the check reads, by its path from the checkout's root: any but the lockfile. */
export const checked = (file: string): boolean =>
  file !== "" && !skipped.has(file);

/**
 * The words a rule finds in `file` that may stay there: those pinned-upstream.ts lists for that
 * file by name, each a rule's whole finding; none for any other file.
 */
export const exceptions = (file: string): readonly Exception[] =>
  exceptionsIn(file);
