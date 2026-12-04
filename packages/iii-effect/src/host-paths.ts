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

// Read once: a worker does not move, and this runs on every string of every event.
let host: Roots | undefined;
const thisHost = (): Roots => {
  host ??= { cwd: process.cwd(), home: homedir() };
  return host;
};

const escape = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// A path starts at a boundary: never inside a word, a URL or another path. A `:` (a PATH-like
// list, `file.ts:/x`), `-` or `=` before it is a boundary.
const BOUNDARY = String.raw`(?<![\w.~%/\\])`;
// What may follow a root: a separator (JSON-escaped too), or the end of the path.
const AFTER_ROOT = String.raw`(?=\\?[\\/]|$|[\s)'":,;])(\\\/|[\\/])?`;
// Directories climbed out of before a root's own segments: `../../` and then the home directory.
const CLIMB = String.raw`(?:\.\.[\\/])+`;

/** The forms a directory takes in text: as is, with forward slashes, as a file URL, JSON-escaped. */
const spellings = (directory: string): string[] => {
  const forward = directory.replaceAll("\\", "/");
  const url = encodeURI(forward);
  const fileUrl = forward.startsWith("/") ? `file://${url}` : `file:///${url}`;
  return [
    ...new Set([
      fileUrl,
      directory,
      forward,
      url,
      forward.replaceAll("/", "\\/"),
    ]),
  ];
};

// A root too short to be specific ("/", "C:\") would match everything.
const specific = (directory: string) =>
  directory
    .replaceAll(/[\\/]+$/gu, "")
    .split(/[\\/]/u)
    .filter(Boolean).length >= 2;

/** `directory` without its leading separator or drive: what a relative path climbs into. */
const fromTop = (directory: string) =>
  directory.replace(/^(?:[A-Za-z]:)?[\\/]+/u, "");

const rootPattern = (directory: string) => {
  const trimmed = directory.replace(/[\\/]+$/u, "");
  const absolute = spellings(trimmed).map(escape).join("|");
  const climbed = [
    ...new Set([fromTop(trimmed), fromTop(trimmed).replaceAll("\\", "/")]),
  ]
    .map(escape)
    .join("|");
  return new RegExp(
    `${BOUNDARY}(?:${absolute}|${CLIMB}(?:${climbed}))${AFTER_ROOT}`,
    "gu"
  );
};

// A dependency, wherever it is installed: kept from its last `node_modules/` on (pnpm nests them).
// Any absolute path can start one, so the boundary is stricter: never after a `:` (a URL's scheme).
const DEPENDENCY =
  /(?<![\w.~%:/\\-])(?:(?:file:\/\/\/?)?(?:~|\/|[A-Za-z]:[\\/])|node_modules[\\/])[^\s()'"]*[\\/]node_modules[\\/]/gu;

interface Compiled {
  readonly pattern: RegExp;
  readonly replacement: string;
}

// Compiled once per pair of roots (in practice, once per process); exported for its test.
const compiled = new Map<string, readonly Compiled[]>();
export const patternsFor = (roots: Roots): readonly Compiled[] => {
  const key = `${roots.cwd}\0${roots.home}`;
  const known = compiled.get(key);
  if (known !== undefined) {
    return known;
  }
  // The worker's directory first: it usually lies under the home directory.
  const made = [
    { directory: roots.cwd, replacement: "" },
    { directory: roots.home, replacement: "~/" },
  ]
    .filter(({ directory }) => specific(directory))
    .toSorted((a, b) => b.directory.length - a.directory.length)
    .map(({ directory, replacement }) => ({
      pattern: rootPattern(directory),
      replacement,
    }));
  if (compiled.size > 8) {
    compiled.clear();
  }
  compiled.set(key, made);
  return made;
};

/**
 * `text` with this host's paths taken out: under the worker's directory a path becomes relative,
 * under the home directory it starts at `~`, and a dependency's path starts at `node_modules/`.
 */
export const cleanPaths = (text: string, roots: Roots = thisHost()): string => {
  let out = text;
  for (const { pattern, replacement } of patternsFor(roots)) {
    out = out.replace(pattern, (_match, separator?: string) => {
      if (separator === undefined) {
        return replacement.replace(/\/$/u, "") || ".";
      }
      // A JSON-escaped path stays escaped.
      return separator === "\\/"
        ? replacement.replace(/\/$/u, "\\/")
        : replacement;
    });
  }
  return out.replaceAll(DEPENDENCY, "node_modules/");
};
