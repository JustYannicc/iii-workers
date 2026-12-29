// The matching rules the settings use, and small readers. Pure: no backend, no Effect.
import { Schema } from "effect";
import type { Types } from "effect";

import type { Change } from "./contracts/shapes.ts";

// Patterns come from settings and repeat on every event: each is compiled once.
const compiled = new Map<string, RegExp>();

/** Text without its accents: "Kühlschrank" reads as "Kuhlschrank". */
export const folded = (text: string) =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").replaceAll(/ß/giu, "ss");

const patternOf = (pattern: string) => {
  const known = compiled.get(pattern);
  if (known !== undefined) {
    return known;
  }
  const escaped = folded(pattern)
    .split("*")
    .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
    .join(".*");
  const made = new RegExp(`^${escaped}$`, "iu");
  compiled.set(pattern, made);
  return made;
};

/** `*` stands for any run of characters; everything else matches itself, case and accents aside. */
export const matches = (pattern: string, value: string): boolean =>
  patternOf(pattern).test(folded(value));

export const matchesAny = (patterns: readonly string[], value: string) =>
  patterns.some((pattern) => matches(pattern, value));

/** The part of a layer id after `<backend>:`, which the name rules read. */
const localOf = (id: string) => id.slice(id.indexOf(":") + 1);

/** Whether a rule names this entity, by its layer id or its backend's own. */
export const names = (patterns: readonly string[], id: string) =>
  matchesAny(patterns, id) || matchesAny(patterns, localOf(id));

const isText = Schema.is(Schema.String);
const isNumber = Schema.is(Schema.Finite);
const isTexts = Schema.is(Schema.Array(Schema.String));

/** An attribute's value when it is text, else null. */
export const text = (value: Schema.Json | undefined): string | null =>
  isText(value) ? value : null;

/** An attribute's value when it is a number, else null. */
export const numberOf = (value: Schema.Json | undefined): number | null =>
  isNumber(value) ? value : null;

/** A value a caller gives as a number, or as text that is one, as a backend reads it; else null. */
export const asNumber = (value: Schema.Json | undefined): number | null => {
  const written = text(value)?.trim();
  return written === undefined || written === ""
    ? numberOf(value)
    : numberOf(Number(written));
};

/** An attribute's value when it is a list of text, else an empty list. */
export const textsOf = (value: Schema.Json | undefined): readonly string[] =>
  isTexts(value) ? value : [];

export const lowerText = (...values: readonly (string | null | undefined)[]) =>
  values
    .filter((value) => value !== null && value !== undefined)
    .join(" ")
    .toLowerCase();

/** Sets `key` on `target` only when `value` is there, so an optional field stays absent. */
export const setWhenPresent = <T, K extends keyof T>(
  target: Types.Mutable<T>,
  key: K,
  value: T[K] | undefined
) => {
  if (value !== undefined) {
    target[key] = value;
  }
};

/** Whether every word of the query is in the haystack. */
export const holdsWords = (haystack: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "")
    .every((word) => haystack.includes(word));

/** Whether a change is worth raising: not ignored, and not attribute noise of a quiet kind. */
export const worthRaising = (
  change: Change,
  options: {
    readonly ignore: readonly string[];
    readonly attributeChanges: readonly string[];
  }
) =>
  !names(options.ignore, change.entity) &&
  (!change.attributesOnly || options.attributeChanges.includes(change.kind));

/** An entity's kind from its id, layer or local: `home-assistant:lock.door` is a lock. */
export const kindOfId = (id: string) => {
  const local = id.slice(id.indexOf(":") + 1);
  return local.slice(0, Math.max(local.indexOf("."), 0)) || "unknown";
};

/**
 * What a wide event may say about what a call names: how many of each kind (`lock: 1`), and how
 * many devices and areas. Never an id: an id in the engine's logs says what the home holds.
 */
export const countsOf = (target?: {
  readonly entities?: readonly string[] | undefined;
  readonly devices?: readonly string[] | undefined;
  readonly areas?: readonly string[] | undefined;
}): string[] => {
  const kinds = new Map<string, number>();
  for (const id of target?.entities ?? []) {
    const kind = kindOfId(id);
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const counts = [...kinds].map(([kind, count]) => `${kind}: ${count}`);
  const devices = target?.devices?.length ?? 0;
  const areas = target?.areas?.length ?? 0;
  if (devices > 0) {
    counts.push(`devices: ${devices}`);
  }
  if (areas > 0) {
    counts.push(`areas: ${areas}`);
  }
  return counts;
};
