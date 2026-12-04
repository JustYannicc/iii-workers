// A wide event as the facts it is found by: one (field, value) pair per leaf, the field a dotted
// path. Pure: the recorder stores what this returns, the search checks its matches against it.

/** What a field can hold, as it is stored and compared. */
export type Value = string | number;

export interface Fact {
  /** The dotted path of the leaf, such as `order.id`. A list's items share the list's path. */
  readonly field: string;
  readonly value: Value;
}

/** Longer values are stored whole in the event and found by their first characters. */
export const MAX_VALUE_CHARS = 256;
// An event with more leaves than this is found by its first ones; the event itself is kept whole.
const MAX_FACTS = 2000;
const MAX_DEPTH = 16;
// In every event and different in nearly each: an event's time is searched as a time range, and
// `duration` ("4ms") repeats `durationMs`.
const NOT_FOUND_BY = new Set(["timestamp", "duration"]);

/** A plain object, not an array: what a wide event and each group of its fields is. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `text` as a JSON object, or `undefined` when it is not JSON or not an object. */
export const parseObject = (
  text: string
): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** A value as it is stored: numbers as numbers, everything else as text, cut to the cap. */
export const stored = (value: string | number | boolean): Value => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  // Well-formed, after the cut: half of a character pair (cut there, or sent that way) is stored
  // by SQLite as U+FFFD, and what JavaScript holds has to be what SQLite gives back.
  return String(value).slice(0, MAX_VALUE_CHARS).toWellFormed();
};

const walk = (value: unknown, path: string, depth: number, out: Fact[]) => {
  if (out.length >= MAX_FACTS || value === null || value === undefined) {
    return;
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    // An empty text says nothing to search by.
    if (path !== "" && value !== "") {
      out.push({ field: path, value: stored(value) });
    }
    return;
  }
  if (depth >= MAX_DEPTH) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      walk(item, path, depth + 1, out);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const name = key.toWellFormed();
      walk(child, path === "" ? name : `${path}.${name}`, depth + 1, out);
    }
  }
};

/**
 * Every leaf of `event` as a fact, without repeats. `{order: {id: 7, tags: ["a", "b"]}}` gives
 * `order.id = 7`, `order.tags = "a"` and `order.tags = "b"`, so a list is found by any of its items.
 * The event's own time and the text form of its duration are left out (`NOT_FOUND_BY`).
 */
export const factsOf = (event: Record<string, unknown>): readonly Fact[] => {
  const all: Fact[] = [];
  walk(event, "", 0, all);
  const seen = new Set<string>();
  return all.filter(({ field, value }) => {
    if (NOT_FOUND_BY.has(field)) {
      return false;
    }
    const key = `${typeof value === "number" ? "n" : "s"}${field}\u0000${value}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

const escapeRegExp = (text: string) =>
  text.replaceAll(/[\\^$.+?()[\]{}|]/gu, String.raw`\$&`);

/**
 * A matcher for field patterns: a dotted path where `*` stands for any run of characters, compared
 * without regard to case. `*password*` matches `user.password` and `oldPasswordHash`; `user.email`
 * matches that field only.
 */
export const fieldMatcher = (
  patterns: readonly string[]
): ((field: string) => boolean) => {
  const cleaned = patterns.map((pattern) => pattern.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return () => false;
  }
  const expression = new RegExp(
    `^(?:${cleaned
      .map((pattern) => pattern.split("*").map(escapeRegExp).join(".*"))
      .join("|")})$`,
    "iu"
  );
  return (field) => expression.test(field);
};

const without = (
  value: unknown,
  path: string,
  drop: (field: string) => boolean,
  removed: string[]
): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => without(item, path, drop, removed));
  }
  if (!isRecord(value)) {
    return value;
  }
  // `fromEntries` keeps a key named `__proto__` as an ordinary key; assignment would not.
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) => {
      const field = path === "" ? key : `${path}.${key}`;
      if (drop(field)) {
        removed.push(field);
        return [];
      }
      return [[key, without(child, field, drop, removed)]];
    })
  );
};

/**
 * `event` without the fields `drop` names, each removed with everything under it, and the paths
 * that were removed. The original is left as it is.
 */
export const withoutFields = (
  event: Record<string, unknown>,
  drop: (field: string) => boolean
): {
  readonly event: Record<string, unknown>;
  readonly removed: readonly string[];
} => {
  const removed: string[] = [];
  const kept = without(event, "", drop, removed);
  return { event: isRecord(kept) ? kept : {}, removed: [...new Set(removed)] };
};
