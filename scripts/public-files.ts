// Which files `pnpm check:public` reads, and with which rules, without reading any: kept apart from
// the check so a test can ask it without running the check.
import path from "node:path";

import { pinOf } from "./pinned-upstream.ts";

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);

/** A file the check reads, by its path from the checkout's root: any but the lockfile. */
export const checked = (file: string): boolean =>
  file !== "" && !skipped.has(file);

/**
 * `file`'s path from `root` with `/` between its parts, as files are listed: only the platform's
 * own separator is turned into `/`, so a backslash in a name on POSIX stays part of the name.
 */
export const nameOf = (root: string, file: string): string =>
  path.relative(root, file).split(path.sep).join("/");

/**
 * The built-in rules, by their reason, the file `name` with these `bytes` is not read with: those
 * pinned-upstream.ts names for it, when it is listed at exactly that path and its bytes hash to the
 * digest recorded there; none for any other file or any other bytes.
 */
export const skippedRules = (
  name: string,
  bytes: Uint8Array
): readonly string[] => pinOf(name, bytes)?.publicRules ?? [];
