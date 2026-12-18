// Digest pins: third-party files copied unchanged, which a check would otherwise stop on (made-up
// addresses in example data, an object's `internal` property, their authors' own `oxlint-disable`
// comments). A pin names one file by its exact path, the SHA-256 of its exact bytes, and what the
// file is read without: built-in check:public rules by their reason, and `lint directives`, which
// leaves its disable comments out of `pnpm lint:counts --since`. Any other path or any other bytes
// is a file of ours, read with every rule: no folder, no glob, no normalised name (`a\b` is not
// `a/b`). The private list applies to a pinned file all the same. The pins live in
// scripts/pinned-files.json, written by `node scripts/pinned-files.ts --pin <path>` for a file
// someone has vetted.
//
// `pinsSince` compares with the merge base: an entry a change adds or changes is a separate finding
// that needs an independent read. The normal public check may use the exact head pin for its file
// scan so that finding stays in the by-hand job; the lander requires that job to pass. A merge base
// with no pins file at all is from before pins were adopted. check:public imports this only for
// files, so its text modes need no install.
import { createHash } from "node:crypto";

import { Schema } from "effect";

import { PIN_BY_HAND } from "./by-hand-messages.ts";
import type { Entry } from "./git-objects.ts";
import { GITLINK } from "./git-objects.ts";

export { PIN_BY_HAND } from "./by-hand-messages.ts";

/** Where the pins are, from the checkout's root. */
export const PINS_FILE = "scripts/pinned-files.json";

/**
 * What to do with a pull request that adds or changes a pin: it is merged by hand after an
 * independent read, as AGENTS.md says, never let through by a label or other switch.
 */
/** What a pin names for a file whose disable comments `lint:counts --since` leaves out. */
export const LINT_DIRECTIVES = "lint directives";

export interface Pin {
  readonly sha256: string;
  /** Built-in check:public rules (by reason) and `lint directives`: what the file is read without. */
  readonly skips: readonly string[];
}

const PinsFile = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      sha256: Schema.String,
      skips: Schema.Array(Schema.String),
    })
  )
);

const SHA256 = /^[0-9a-f]{64}$/u;

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * The pins in `json` (empty text: none), by path. Throws on a pin that is malformed or names
 * something it may not skip: anything but a built-in rule's reason in `reasons` and
 * `lint directives`, so the private list is never skipped.
 */
export const readPins = (
  json: string,
  reasons: readonly string[]
): Map<string, Pin> => {
  if (json.trim() === "") {
    return new Map();
  }
  const pins = new Map<string, Pin>();
  const wrong: string[] = [];
  for (const [file, pin] of Object.entries(
    Schema.decodeUnknownSync(PinsFile)(json)
  )) {
    const unknown = pin.skips.filter(
      (skip) => skip !== LINT_DIRECTIVES && !reasons.includes(skip)
    );
    if (!SHA256.test(pin.sha256)) {
      wrong.push(`${file}: sha256 is not 64 lowercase hex digits`);
    } else if (pin.skips.length === 0) {
      wrong.push(`${file}: skips nothing, so it needs no pin`);
    } else if (new Set(pin.skips).size !== pin.skips.length) {
      wrong.push(`${file}: names a skip twice`);
    } else if (unknown.length > 0) {
      wrong.push(
        `${file}: ${unknown.map((skip) => JSON.stringify(skip)).join(", ")} is not a built-in rule's reason or "${LINT_DIRECTIVES}"`
      );
    }
    pins.set(file, pin);
  }
  if (wrong.length > 0) {
    throw new Error(`${PINS_FILE}:\n${wrong.join("\n")}`);
  }
  return pins;
};

const samePin = (a: Pin, b: Pin) =>
  a.sha256 === b.sha256 &&
  a.skips.length === b.skips.length &&
  a.skips.every((skip) => b.skips.includes(skip));

/** The pins a change may rely on, and the entries it added or changed. */
export interface Trusted {
  readonly pins: Map<string, Pin>;
  /** One finding per entry the change added or changed. */
  readonly changed: string[];
  /** The entries the merge base does not have, keyed by their exact path. */
  readonly changedPins: Map<string, Pin>;
  /** The merge base has no pins file: pins are being adopted, and the change's own are read. */
  readonly adopting: boolean;
}

/**
 * The pins a change from the merge base (`base`: its pins file's text, or `undefined` when it has
 * none) to `head` (the change's pins file's text) may rely on: those the base has, unchanged.
 */
export const pinsSince = (
  base: string | undefined,
  head: string,
  reasons: readonly string[],
  existedBefore = false
): Trusted => {
  const after = readPins(head, reasons);
  if (base === undefined && !existedBefore) {
    return { adopting: true, changed: [], changedPins: new Map(), pins: after };
  }
  const before =
    base === undefined ? new Map<string, Pin>() : readPins(base, reasons);
  const pins = new Map<string, Pin>();
  const changed: string[] = [];
  const changedPins = new Map<string, Pin>();
  for (const [file, pin] of after) {
    const was = before.get(file);
    if (was !== undefined && samePin(was, pin)) {
      pins.set(file, pin);
    } else {
      changedPins.set(file, pin);
      changed.push(
        `${PINS_FILE} gained or changed an entry for ${file}, which needs an independent read before it can be merged. Fix: take the entry out; or, for vetted third-party bytes, ${PIN_BY_HAND}.`
      );
    }
  }
  return { adopting: false, changed, changedPins, pins };
};

/** The pin `entry` with these `bytes` has: its path listed exactly, its bytes those recorded. */
export const pinOf = (
  pins: ReadonlyMap<string, Pin>,
  entry: Entry,
  bytes: Uint8Array
): Pin | undefined => {
  const pin =
    entry.exact && entry.mode !== GITLINK ? pins.get(entry.name) : undefined;
  return pin !== undefined && sha256(bytes) === pin.sha256 ? pin : undefined;
};
