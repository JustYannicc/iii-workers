// Absolute paths of this host taken out of text that leaves the process: a defect's message and
// stack, on the wire, in the wide event, in the trace. Only real paths under known roots are
// touched (the worker's directory, the home directory, a dependency directory), so URLs, dates,
// fractions and prose pass unchanged, and cleaning twice changes nothing.
import { homedir } from "node:os";

export interface Roots {
  /** The worker's own directory: paths under it become relative. */
  readonly cwd: string;
  /** The home directory: paths under it start at `~`. */
  readonly home: string;
}

const thisHost = (): Roots => ({ cwd: process.cwd(), home: homedir() });

const escape = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// A path starts at a boundary: never inside a word, a URL or another path.
const BOUNDARY = String.raw`(?<![\w.~%:/\\-])`;
// What may follow a root: a separator, or the end of the path.
const AFTER_ROOT = String.raw`(?=[\\/]|$|[\s)'":,;])`;

/** The forms a directory takes in text: as is, with forward slashes, as a file URL. */
const spellings = (directory: string): string[] => {
  const forward = directory.replaceAll("\\", "/");
  const url = encodeURI(forward);
  const fileUrl = forward.startsWith("/") ? `file://${url}` : `file:///${url}`;
  return [...new Set([fileUrl, directory, forward, url])];
};

// A root too short to be specific ("/", "C:\") would match everything.
const specific = (directory: string) =>
  directory
    .replaceAll(/[\\/]+$/gu, "")
    .split(/[\\/]/u)
    .filter(Boolean).length >= 2;

const rootPattern = (directory: string) =>
  new RegExp(
    `${BOUNDARY}(?:${spellings(directory.replace(/[\\/]+$/u, ""))
      .map(escape)
      .join("|")})${AFTER_ROOT}([\\\\/])?`,
    "gu"
  );

// A dependency, wherever it is installed: kept from its last `node_modules/` on (pnpm nests them).
const DEPENDENCY = new RegExp(
  String.raw`${BOUNDARY}(?:(?:file:\/\/\/?)?(?:~|\/|[A-Za-z]:[\\/])|node_modules[\\/])[^\s()'"]*[\\/]node_modules[\\/]`,
  "gu"
);

/**
 * `text` with this host's paths taken out: under the worker's directory a path becomes relative,
 * under the home directory it starts at `~`, and a dependency's path starts at `node_modules/`.
 */
export const cleanPaths = (text: string, roots: Roots = thisHost()): string => {
  let out = text;
  // The worker's directory first: it usually lies under the home directory.
  const ordered = [
    { directory: roots.cwd, replacement: "" },
    { directory: roots.home, replacement: "~/" },
  ]
    .filter(({ directory }) => specific(directory))
    .toSorted((a, b) => b.directory.length - a.directory.length);
  for (const { directory, replacement } of ordered) {
    out = out.replace(rootPattern(directory), (_match, separator?: string) =>
      separator === undefined
        ? replacement.replace(/\/$/u, "") || "."
        : replacement
    );
  }
  return out.replaceAll(DEPENDENCY, "node_modules/");
};
