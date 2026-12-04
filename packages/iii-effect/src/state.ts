// The part of iii's `state` worker this package and its adapters use (iii 0.27), and an
// in-memory twin with the same answers for the test layer.
import { Schema } from "effect";

import { defineFunction } from "./contract.ts";
import { isRecord } from "./event-safe.ts";

const Slot = Schema.Struct({ key: Schema.String, scope: Schema.String });
const Stored = Schema.Unknown.annotate({
  description: "The stored value; null when there is none.",
});

export const stateGet = defineFunction({
  description: "Read the value stored at a key in a state scope.",
  id: "state::get",
  input: Slot,
  output: Stored,
});

export const stateSet = defineFunction({
  description: "Store a value at a key in a state scope, whatever is there.",
  id: "state::set",
  input: Schema.Struct({
    key: Schema.String,
    scope: Schema.String,
    value: Schema.Unknown,
  }),
  output: Schema.Struct({
    new_value: Schema.Unknown,
    old_value: Schema.optional(Schema.Unknown),
  }),
});

export const stateSwap = defineFunction({
  description:
    "Set a value only if it currently equals `expected` (absent: only if there is none).",
  id: "state::compare-and-set",
  input: Schema.Struct({
    expected: Schema.optional(Schema.Unknown),
    key: Schema.String,
    scope: Schema.String,
    value: Schema.Unknown,
  }),
  output: Schema.Struct({
    current: Schema.optional(Schema.Unknown),
    swapped: Schema.Boolean,
  }),
});

export const stateTake = defineFunction({
  description:
    "Delete the value at a key and return it (null when there was none).",
  id: "state::delete",
  input: Slot,
  output: Stored,
});

export const stateList = defineFunction({
  description: "Every value stored in a state scope.",
  id: "state::list",
  input: Schema.Struct({ scope: Schema.String }),
  output: Schema.Array(Schema.Unknown),
});

export const stateKeys = defineFunction({
  description: "The keys stored in a state scope.",
  id: "state::list_keys",
  input: Schema.Struct({ scope: Schema.String }),
  output: Schema.Struct({ keys: Schema.Array(Schema.String) }),
});

/** JSON with object keys sorted: equal for structurally equal values, as the state worker compares. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, child: unknown) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? Object.fromEntries(
          Object.entries(child).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : child
  );

const field = (payload: unknown, key: string): unknown =>
  isRecord(payload) ? payload[key] : undefined;

const read = (text: string | undefined): unknown =>
  text === undefined ? null : JSON.parse(text);

/**
 * The state worker in memory: answers `state::get`, `set`, `compare-and-set`, `delete`, `list`
 * and `list_keys` as the engine's does, or `undefined` for any other function.
 */
export const memoryState = () => {
  const scopes = new Map<string, Map<string, string>>();
  const slots = (scope: unknown) => {
    const name = String(scope);
    const existing = scopes.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const created = new Map<string, string>();
    scopes.set(name, created);
    return created;
  };
  const handlers: Record<string, (payload: unknown) => unknown> = {
    [stateGet.id]: (payload) =>
      read(slots(field(payload, "scope")).get(String(field(payload, "key")))),
    [stateList.id]: (payload) =>
      [...slots(field(payload, "scope")).values()].map(read),
    [stateSet.id]: (payload) => {
      const scope = slots(field(payload, "scope"));
      const key = String(field(payload, "key"));
      const old = read(scope.get(key));
      const value = field(payload, "value");
      scope.set(key, JSON.stringify(value));
      return { new_value: value, old_value: old };
    },
    [stateSwap.id]: (payload) => {
      const scope = slots(field(payload, "scope"));
      const key = String(field(payload, "key"));
      const current = scope.get(key);
      const expected = field(payload, "expected");
      // A stored null counts as absent, as the state worker treats it.
      const matches =
        expected === undefined || expected === null
          ? current === undefined || current === "null"
          : current !== undefined &&
            canonical(JSON.parse(current)) === canonical(expected);
      if (!matches) {
        return { current: read(current), swapped: false };
      }
      scope.set(key, JSON.stringify(field(payload, "value")));
      return { swapped: true };
    },
    [stateTake.id]: (payload) => {
      const scope = slots(field(payload, "scope"));
      const key = String(field(payload, "key"));
      const current = scope.get(key);
      scope.delete(key);
      return read(current);
    },
    [stateKeys.id]: (payload) => ({
      keys: [...slots(field(payload, "scope")).keys()],
    }),
  };
  return (
    functionId: string,
    payload: unknown
  ): { value: unknown } | undefined => {
    const handler = handlers[functionId];
    return handler === undefined ? undefined : { value: handler(payload) };
  };
};
