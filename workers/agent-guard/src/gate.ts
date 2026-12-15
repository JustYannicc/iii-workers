// approval-gate's floor, as the guard needs it: a function classified `asks` goes on to the gate
// only while the gate's always_ask holds it, since the gate in mode full lets through anything
// else. The guard reads the gate's entry each time it needs it, so a floor changed since is seen.
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { matchesGlob } from "./globs.ts";

const gateEntry = defineFunction({
  description: "approval-gate's own configuration entry id.",
  id: "approval-gate::configuration-id",
  input: Schema.Struct({}),
  output: Schema.Struct({ id: Schema.String }),
});

const Floor = Schema.Struct({
  never: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  always_ask: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
});

const getEntry = defineFunction({
  description: "A configuration entry, as stored.",
  id: "configuration::get",
  input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
  output: Schema.Struct({
    value: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  }),
});

const setEntry = defineFunction({
  description: "Replaces a configuration entry's value.",
  id: "configuration::set",
  input: Schema.Struct({ id: Schema.String, value: Schema.Json }),
  output: Schema.Json,
});

const decodeFloor = Schema.decodeUnknownOption(Floor);
const decodeEntry = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json)
);

const matchesAny = (
  list: readonly string[] | null | undefined,
  functionId: string,
  namespace: string
) => (list ?? []).some((p) => matchesGlob(p, functionId, namespace));

const readGate = Effect.gen(function* read() {
  const { id } = yield* call(gateEntry, {});
  const { value } = yield* call(getEntry, { id, raw: true });
  return { id, value: value ?? {} };
});

/** Whether the gate holds every call of the function for the person now: in always_ask and not in never. */
export const gateHolds = (functionId: string, namespace: string) =>
  readGate.pipe(
    Effect.map(({ value }) => {
      const floor = decodeFloor(value);
      if (floor._tag === "None") {
        return false;
      }
      return (
        matchesAny(floor.value.always_ask, functionId, namespace) &&
        !matchesAny(floor.value.never, functionId, namespace)
      );
    }),
    Effect.orElseSucceed(() => false)
  );

/**
 * Adds exact ids to the gate's always_ask, keeping the rest of its entry as stored. The gate's
 * own hook keeps agents from this; the guard's list denies `agent-guard::classify` to them too.
 */
export const holdInGate = (ids: readonly string[]) =>
  Effect.gen(function* hold() {
    const { id, value } = yield* readGate;
    const floor = decodeFloor(value);
    const current = floor._tag === "Some" ? (floor.value.always_ask ?? []) : [];
    const added = ids.filter((each) => !current.includes(each));
    if (added.length === 0) {
      return [];
    }
    const entry = decodeEntry(value);
    const stored = entry._tag === "Some" ? entry.value : {};
    yield* call(setEntry, {
      id,
      value: { ...stored, always_ask: [...current, ...added] },
    });
    return added;
  });
