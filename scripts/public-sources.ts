// The files check:public reads, from git's objects (git-objects.ts): a commit's tree, or the index
// for what is about to be committed, and, for a commit, every blob a commit since the merge base
// added that the tree no longer has, since pushing a branch publishes every commit of it. Each is
// read with every rule but those its digest pin names (pins.ts); the private list applies to every
// file, the lockfile included. Pins are trusted as the merge base has them, never as the change
// has them: with no merge base, none is. A pin that no longer fits its file, and a pin the change
// added or changed, are findings of their own. Every decoding of a file is read (public-text.ts).
import {
  commitOf,
  entryOf,
  GITLINK,
  git,
  indexEntries,
  pathHasHistory,
  readBlobs,
  treeEntries,
} from "./git-objects.ts";
import type { Entry } from "./git-objects.ts";
import { directivesIn } from "./oxlint-directives.ts";
import {
  LINT_DIRECTIVES,
  PINS_FILE,
  pinOf,
  pinsSince,
  readPins,
  sha256,
} from "./pins.ts";
import type { Pin, Trusted } from "./pins.ts";
import { BUILT_IN_REASONS, problems } from "./public-patterns.ts";
import type { Source } from "./public-patterns.ts";
import { isLfsPointer, readings } from "./public-text.ts";

/** Where the files come from: a commit's tree, or the index (all of it, or these paths). */
export type From =
  | { readonly commit: string }
  | { readonly staged: true; readonly paths?: readonly string[] };

export interface Files {
  readonly sources: Source[];
  /** Pins that no longer fit their file, or that the change added, and paths that are not there. */
  readonly problems: string[];
  /** Matches a changed pin would hide from the normal public check, paired with its skip reasons. */
  readonly pinSuppressions: {
    readonly lintDirectives: {
      readonly directive: string;
      readonly line: number;
    }[];
    readonly source: Source;
    readonly reasons: readonly string[];
  }[];
  /** Where the trusted pins came from. */
  readonly pinsFrom: "merge base" | "adopting" | "none";
}

const NO_OBJECT = /^0+$/u;

/** The built-in rules, by reason, that find something in `lines`. */
const reasonsFound = (lines: readonly string[]): Set<string> =>
  new Set(
    lines.flatMap((line) =>
      problems(line).map((found) => found.slice(0, found.lastIndexOf(': "')))
    )
  );

const pinProblems = (
  entry: Entry,
  bytes: Buffer,
  lines: readonly string[],
  skips: readonly string[]
): string[] => {
  const found = reasonsFound(lines);
  const unneeded = skips.filter(
    (skip) => skip !== LINT_DIRECTIVES && !found.has(skip)
  );
  return unneeded.length === 0
    ? []
    : [
        `${entry.name}: pinned to be read without ${unneeded.map((skip) => JSON.stringify(skip)).join(", ")}, which finds nothing in it (sha256 ${sha256(bytes)}). Fix: take that out of its pin in ${PINS_FILE}.`,
      ];
};

interface Selection {
  readonly chosen: Entry[];
  readonly missing: string[];
}

const selected = (
  entries: readonly Entry[],
  paths: readonly string[] | undefined
): Selection => {
  if (paths === undefined) {
    return { chosen: [...entries], missing: [] };
  }
  const chosen: Entry[] = [];
  const missing: string[] = [];
  for (const file of paths) {
    const bytes = Buffer.from(file, "utf-8");
    const found = entries.find((entry) => entry.path.equals(bytes));
    if (found === undefined) {
      missing.push(
        `${file}: not in the index, so there is nothing of it to check. Fix: stage it (git add), or leave it out.`
      );
    } else {
      chosen.push(found);
    }
  }
  return { chosen, missing };
};

/** A path's bytes and a blob, as one key. */
const blobKey = (entry: Entry) =>
  `${entry.path.toString("latin1")}\0${entry.oid}`;

/** A blob a commit since the merge base added, and the commit. */
interface Between {
  readonly entry: Entry;
  readonly commit: string;
}

/**
 * Every blob a commit in `base..tip` added or changed (against each of its parents, renames not
 * followed) that neither the tip's tree nor the merge base's has at the same path.
 */
const blobsBetween = (
  root: string,
  base: string,
  tip: string,
  kept: ReadonlySet<string>
): Between[] => {
  const found = new Map<string, Between>();
  const commits = git(root, ["rev-list", "--end-of-options", `${base}..${tip}`])
    .toString("latin1")
    .split("\n")
    .filter((line) => line !== "");
  for (const commit of commits) {
    const fields = git(root, [
      "diff-tree",
      "-r",
      "-z",
      "-m",
      "--root",
      "--no-renames",
      "--no-commit-id",
      "--end-of-options",
      commit,
    ])
      .toString("latin1")
      .split("\0");
    for (let at = 0; at + 1 < fields.length; at += 2) {
      // `:<old mode> <new mode> <old oid> <new oid> <status>`, then the path.
      const [, mode = "", , oid = ""] = (fields[at] ?? "").slice(1).split(" ");
      const path = Buffer.from(fields[at + 1] ?? "", "latin1");
      const entry = entryOf(path, mode, oid);
      if (!NO_OBJECT.test(oid) && !kept.has(blobKey(entry))) {
        found.set(
          blobKey(entry),
          found.get(blobKey(entry)) ?? { commit, entry }
        );
      }
    }
  }
  return [...found.values()];
};

/** The text of the pins file among `entries`, or nothing when there is none. */
const pinsText = (
  entries: readonly Entry[],
  blobs: ReadonlyMap<string, Buffer>
): string | undefined => {
  const entry = entries.find(
    (each) => each.exact && each.name === PINS_FILE && each.mode !== GITLINK
  );
  return entry === undefined
    ? undefined
    : (blobs.get(entry.oid) ?? Buffer.alloc(0)).toString("utf-8");
};

const trustedPins = (
  root: string,
  base: readonly Entry[] | null,
  baseCommit: string | null,
  head: readonly Entry[],
  blobs: ReadonlyMap<string, Buffer>
): Trusted & { readonly from: Files["pinsFrom"] } => {
  const after = pinsText(head, blobs) ?? "";
  if (base === null) {
    return {
      adopting: false,
      changed: [],
      changedPins: new Map(),
      from: "none",
      pins: new Map(),
    };
  }
  const basePins = pinsText(base, blobs);
  const trusted = pinsSince(
    basePins,
    after,
    BUILT_IN_REASONS,
    basePins === undefined &&
      baseCommit !== null &&
      pathHasHistory(root, baseCommit, PINS_FILE)
  );
  return { ...trusted, from: trusted.adopting ? "adopting" : "merge base" };
};

/** Candidate pins are read for regular CI only; by-hand mode compares them with the merge base. */
const pinsForSourceRead = (
  trustChangedPins: boolean,
  base: string | null,
  entries: readonly Entry[],
  blobs: ReadonlyMap<string, Buffer>,
  trusted: ReadonlyMap<string, Pin>
): ReadonlyMap<string, Pin> =>
  trustChangedPins && base !== null
    ? readPins(pinsText(entries, blobs) ?? "", BUILT_IN_REASONS)
    : trusted;

const MARKER = /check-public: allow/gu;

/** One file to read: its entry, its bytes, and the name a report gives it. */
interface Read {
  readonly entry: Entry;
  readonly bytes: Buffer;
  readonly name: string;
}

const sourcesOf = (
  { entry, bytes, name }: Read,
  pins: ReadonlyMap<string, Pin>,
  found: string[]
): Source[] => {
  const decoded = readings(bytes);
  const pin = pinOf(pins, entry, bytes);
  const listed =
    entry.exact && entry.mode !== GITLINK ? pins.get(entry.name) : undefined;
  if (isLfsPointer(bytes)) {
    found.push(
      `${name}: a Git LFS pointer. GitHub serves the object it points to, which this check cannot read. Fix: commit the file itself.`
    );
  }
  if (listed !== undefined && pin === undefined) {
    found.push(
      `${name}: pinned, but its bytes are not the ones recorded (sha256 ${sha256(bytes)}, pinned ${listed.sha256}), so it is read with every rule. Fix: check the new bytes are the third party's, then node scripts/pinned-files.ts --pin ${entry.name}; or take its pin out.`
    );
  }
  if (pin !== undefined) {
    found.push(...pinProblems(entry, bytes, decoded.flat(), pin.skips));
  }
  // A private rule's exemptions match the exact path git records, and never a path that is not
  // UTF-8.
  const exemptName = entry.exact ? entry.name : null;
  // The path is published as much as the bytes: each reading of it is a line of its own, read
  // with every rule (a pin vouches for the bytes, not the name), and an allow marker in it allows
  // nothing.
  const pathLines = readings(entry.path)
    .flat()
    .map((line) => line.replaceAll(MARKER, "check-public allow"));
  return [
    ...decoded.map((lines) => ({
      exemptName,
      lines,
      name,
      skipping: pin?.skips.filter((skip) => skip !== LINT_DIRECTIVES) ?? [],
      text: false,
    })),
    ...pathLines.map((line) => ({
      exemptName,
      lines: [line],
      name: `${name} (its path)`,
      text: false,
    })),
  ];
};

/**
 * The files of `from` in `root`, ready for flaggedLines, and what is wrong with their pins. `base`
 * is the merge base the pins are trusted from, or `null` when there is none (no pin is trusted).
 */
export const fileSources = (
  root: string,
  from: From,
  base: string | null,
  { trustChangedPins = false }: { readonly trustChangedPins?: boolean } = {}
): Files => {
  const tip = "commit" in from ? commitOf(root, from.commit) : undefined;
  const entries =
    tip === undefined ? indexEntries(root) : treeEntries(root, tip);
  const baseEntries = base === null ? null : treeEntries(root, base);
  const whole = !("paths" in from) || from.paths === undefined;
  const { chosen, missing } = selected(
    entries,
    "paths" in from ? from.paths : undefined
  );
  const between =
    tip === undefined || base === null
      ? []
      : blobsBetween(
          root,
          base,
          tip,
          new Set([...entries, ...(baseEntries ?? [])].map(blobKey))
        );
  const pinsEntries = [...entries, ...(baseEntries ?? [])].filter(
    (entry) => entry.exact && entry.name === PINS_FILE && entry.mode !== GITLINK
  );
  const blobs = readBlobs(root, [
    ...chosen
      .filter((entry) => entry.mode !== GITLINK)
      .map((entry) => entry.oid),
    ...between
      .filter(({ entry }) => entry.mode !== GITLINK)
      .map(({ entry }) => entry.oid),
    ...pinsEntries.map((entry) => entry.oid),
  ]);
  const trusted = trustedPins(root, baseEntries, base, entries, blobs);
  const sourcePins = pinsForSourceRead(
    trustChangedPins,
    base,
    entries,
    blobs,
    trusted.pins
  );
  const found: string[] = [...missing];
  const checksPins =
    whole || chosen.some((entry) => entry.exact && entry.name === PINS_FILE);
  if (checksPins) {
    found.push(...trusted.changed);
  }
  const reads: Read[] = [
    ...chosen.map((entry) => ({ entry, name: entry.name })),
    ...between.map(({ commit, entry }) => ({
      entry,
      name: `${entry.name} (at ${commit.slice(0, 8)})`,
    })),
  ].map((read) => ({
    ...read,
    bytes: blobs.get(read.entry.oid) ?? Buffer.alloc(0),
  }));
  const sources = reads.flatMap((read) => sourcesOf(read, sourcePins, found));
  const pinSuppressions = checksPins
    ? reads.flatMap((read) => {
        const pin = pinOf(trusted.changedPins, read.entry, read.bytes);
        if (pin === undefined) {
          return [];
        }
        return sourcesOf(read, trusted.pins, []).flatMap((source) => {
          if (source.name !== read.name) {
            return [];
          }
          const text = source.lines.join("\n");
          const lintDirectives = pin.skips.includes(LINT_DIRECTIVES)
            ? directivesIn(source.name, text).map(({ end, line, start }) => ({
                directive: text.slice(start, end),
                line,
              }))
            : [];
          return [{ lintDirectives, reasons: pin.skips, source }];
        });
      })
    : [];
  if (whole) {
    const names = new Set(
      entries
        .filter((entry) => entry.exact && entry.mode !== GITLINK)
        .map((entry) => entry.name)
    );
    const listed = readPins(pinsText(entries, blobs) ?? "", BUILT_IN_REASONS);
    for (const file of listed.keys()) {
      if (!names.has(file)) {
        found.push(
          `${file}: pinned in ${PINS_FILE}, but there is no such file. Fix: take its pin out.`
        );
      }
    }
  }
  return { pinSuppressions, pinsFrom: trusted.from, problems: found, sources };
};
