// The shape of the Effect map: one row per Effect capability, as docs/effect-on-iii.md shows it,
// and every module of every Effect package placed on a row or marked as running in one process.

/**
 * How far the code that puts a capability on iii has come, in the order the counts show them:
 * `works` (Effect's own code runs on iii with nothing added), `adapter` (the code that connects it
 * is in this repository), `designed` (a design exists, no code), `does-not-fit` (iii has nothing
 * for it to stand on, or already does it another way).
 */
export const STATUSES = [
  "works",
  "adapter",
  "designed",
  "does-not-fit",
] as const;
export type Status = (typeof STATUSES)[number];

/**
 * How we know. Paths are relative to the repository root and must exist; a path into Effect is
 * written `effect/src/<module>.ts` (or `@effect/<package>/src/<module>.ts`) and is read in the
 * installed package. A row with neither `engine` nor `test` counts as unverified.
 */
export interface Evidence {
  /** Scripts that ran it on a real iii engine. */
  readonly engine?: readonly string[];
  /** Tests that run it with no engine. */
  readonly test?: readonly string[];
  /** Source that was read to say it. */
  readonly source?: readonly string[];
  /** What was not checked, said plainly. */
  readonly unverified?: string;
  /** Anything a reader needs to weigh the evidence ("against a stand-in", "scripted model"). */
  readonly note?: string;
}

export interface Row {
  /** Stable, kebab-case; modules point at it. */
  readonly id: string;
  /** The Effect API a worker author reaches for (Markdown). */
  readonly capability: string;
  /** What it becomes on iii (Markdown). */
  readonly onIii: string;
  /** The iii worker and functions behind it, or "nothing: in-process". */
  readonly backedBy: string;
  /** The code in this repository that connects the two, or "none". */
  readonly adapter: string;
  readonly status: Status;
  readonly evidence: Evidence;
}

/**
 * Where a group of modules lands. A module is named as it is imported: `effect/Effect`,
 * `effect/http/HttpClient`, `@effect/platform-node/NodeFileSystem`, and a package's own entry
 * point by the package name (`@effect/vitest`). Every module of every package in packages.ts is
 * in exactly one placement.
 */
export type Placement =
  /** The modules are what a matrix row is about. */
  | { readonly row: string; readonly modules: readonly string[] }
  /** They run in one process and need nothing on iii; the reason says why. */
  | { readonly inProcess: string; readonly modules: readonly string[] };

export interface Area {
  /** The heading in docs/effect-on-iii.md, and the generated table's marker. */
  readonly title: string;
  readonly rows: readonly Row[];
}

/** One Effect package as packages.ts lists it. */
export interface PackageEntry {
  readonly version: string;
  /** Whether the workspace installs it, so the check reads its files instead of npm's. */
  readonly installed: boolean;
  /** Its modules, named as imported; the package's own name only when its root entry counts. */
  readonly modules: readonly string[];
}

/** packages.ts's `PACKAGES`: every Effect package on the installed `effect`'s line, by name. */
export type Packages = Readonly<Record<string, PackageEntry>>;
