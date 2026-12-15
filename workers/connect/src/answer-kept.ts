// What a service that lists discovered items declares its answers keep, path by path, and the
// copy of an answer that holds only that: nothing of such an answer reaches the caller except
// the fields its worker declared for that path, of the declared types. Everything else is
// dropped; an answer that is not what was declared at its top is not handed back at all.
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

/**
 * What an answer, or part of one, keeps: a string, a number or a yes or no; a list of one kind;
 * or an object, of which only the named fields, each of its kind, are kept.
 */
export type Kept =
  | "boolean"
  | "number"
  | "string"
  | { readonly list: Kept }
  | { readonly fields: { readonly [name: string]: Kept } };

export const KeptSchema: Schema.Codec<Kept> = Schema.Union([
  Schema.Literals(["boolean", "number", "string"]),
  Schema.Struct({
    list: Schema.suspend((): Schema.Codec<Kept> => KeptSchema),
  }),
  Schema.Struct({
    fields: Schema.Record(
      Schema.String,
      Schema.suspend((): Schema.Codec<Kept> => KeptSchema)
    ),
  }),
]).annotate({
  description:
    'What an answer keeps: "string", "number", "boolean", { list: <kept> }, or { fields: { <name>: <kept> } }, of which only the named fields are kept.',
  identifier: "Kept",
});

/** How deep a declaration of what an answer keeps may go. */
export const MOST_KEPT_DEPTH = 16;

/** Every field name a declaration keeps, at any depth, and how deep it goes. */
export const namesIn = (kept: Kept) => {
  const names: string[] = [];
  let depth = 0;
  const waiting: { readonly kept: Kept; readonly level: number }[] = [
    { kept, level: 1 },
  ];
  while (waiting.length > 0) {
    const next = waiting.pop();
    if (next !== undefined) {
      depth = Math.max(depth, next.level);
      if (Predicate.isObject(next.kept) && "list" in next.kept) {
        waiting.push({ kept: next.kept.list, level: next.level + 1 });
      } else if (Predicate.isObject(next.kept)) {
        for (const [name, inner] of Object.entries(next.kept.fields)) {
          names.push(name);
          waiting.push({ kept: inner, level: next.level + 1 });
        }
      }
    }
  }
  return { depth, names };
};

const AnyList = Schema.Array(Schema.Unknown);

/** A parsed answer, or a part of one: whatever JSON holds. */
export type Answered = (typeof AnyList.Type)[number];

/** A copied answer, or a part of one. */
export type Copy = typeof Schema.Json.Type;

/** What a copy holds where a value did not have its declared kind: nothing. */
const DROPPED = Symbol("dropped");

const copyOf = (kept: Kept, value: Answered): Copy | typeof DROPPED => {
  if (kept === "string") {
    return Predicate.isString(value) ? value : DROPPED;
  }
  if (kept === "number") {
    return Predicate.isNumber(value) && Number.isFinite(value)
      ? value
      : DROPPED;
  }
  if (kept === "boolean") {
    return Predicate.isBoolean(value) ? value : DROPPED;
  }
  if ("list" in kept) {
    if (!Array.isArray(value)) {
      return DROPPED;
    }
    const items: Copy[] = [];
    for (const each of value) {
      const copied = copyOf(kept.list, each);
      if (copied !== DROPPED) {
        items.push(copied);
      }
    }
    return items;
  }
  if (!Predicate.isObject(value) || Array.isArray(value)) {
    return DROPPED;
  }
  const copy: Record<string, Copy> = {};
  for (const [name, inner] of Object.entries(kept.fields)) {
    if (Object.hasOwn(value, name)) {
      const copied = copyOf(inner, value[name]);
      if (copied !== DROPPED) {
        // Defined, not assigned: a field named __proto__ is a field like any other.
        Object.defineProperty(copy, name, {
          configurable: true,
          enumerable: true,
          value: copied,
          writable: true,
        });
      }
    }
  }
  return copy;
};

/**
 * A copy of a parsed answer with only what the declaration keeps: fields not named are dropped,
 * and so is a field or a list's entry not of its declared kind. Nothing, when the answer is not
 * of the declared kind at its top (a list where an object was declared). Only what is declared
 * is walked, so the copy costs no more than the answer's own size.
 */
export const copiedOut = (
  kept: Kept,
  answer: Answered
): { readonly value: Copy } | undefined => {
  const copied = copyOf(kept, answer);
  return copied === DROPPED ? undefined : { value: copied };
};
