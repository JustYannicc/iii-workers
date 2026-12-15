// approval-gate, as the guard needs it: a function classified `asks` goes on to the gate only while
// the gate would hold it for the person, since the gate in mode full lets through anything else.
// The guard asks the gate's own probe (approval::evaluate) at each such call, so what decides is
// the configuration the gate runs, not what is stored: a stored floor the gate refused to load
// holds nothing. Classifying `asks` writes the gate's stored always_ask, which the gate reloads.
import { Duration, Effect, Schema } from "effect";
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

/** The gate's probe: what it would decide for this call, deciding nothing and writing nothing. */
const EvaluateInput = Schema.Struct({
  session_id: Schema.String,
  function_id: Schema.String,
  namespace: Schema.optionalKey(Schema.String),
  implicit_namespace: Schema.optionalKey(Schema.String),
});

const evaluate = defineFunction({
  description:
    "What approval-gate would decide for a call, without deciding it.",
  id: "approval::evaluate",
  input: EvaluateInput,
  output: Schema.Struct({
    verdict: Schema.Literals(["allow", "needs_approval", "deny"]),
    reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

/** The session the page's question is asked for: a fresh one, on the gate's defaults. */
export const PAGE_SESSION = "agent-guard-page";

const readGate = Effect.gen(function* read() {
  const { id } = yield* call(gateEntry, {});
  const { value } = yield* call(getEntry, { id, raw: true });
  return { id, value: value ?? {} };
});

/** Where a call runs, as the harness gives it: its namespace, and where a call naming none goes. */
export interface Where {
  readonly namespace: string | undefined;
  readonly implicit: string | undefined;
}

const matchesAny = (
  list: readonly string[] | null | undefined,
  functionId: string,
  namespace: string | undefined
) => (list ?? []).some((p) => matchesGlob(p, functionId, namespace));

/** Whether the gate's stored floor puts the function in always_ask and not in never. */
const inFloor = (functionId: string, namespace: string | undefined) =>
  readGate.pipe(
    Effect.map(({ value }) => {
      const floor = decodeFloor(value);
      return (
        floor._tag === "Some" &&
        matchesAny(floor.value.always_ask, functionId, namespace) &&
        !matchesAny(floor.value.never, functionId, namespace)
      );
    })
  );

/**
 * Whether the gate holds every call of this function for the person in `session`. Two answers
 * must agree: the gate's probe, as it runs now, says it would hold the call; and its floor puts
 * the function in always_ask, which no allow rule lifts (the probe sees no arguments, so an allow
 * rule constrained on them could let the real call through where the probe held it). An allow, a
 * deny, no gate or no answer: not held, so the guard refuses the call.
 */
/** The probe's question, carrying the call's namespaces only as far as the harness gave them. */
const probeOf = (
  functionId: string,
  where: Where,
  session: string
): typeof EvaluateInput.Type => {
  let probe: typeof EvaluateInput.Type = {
    function_id: functionId,
    session_id: session,
  };
  if (where.namespace !== undefined) {
    probe = { ...probe, namespace: where.namespace };
  }
  if (where.implicit !== undefined) {
    probe = { ...probe, implicit_namespace: where.implicit };
  }
  return probe;
};

export const gateHolds = (functionId: string, where: Where, session: string) =>
  Effect.all(
    [
      call(evaluate, probeOf(functionId, where, session), {
        timeout: Duration.seconds(2),
      }).pipe(Effect.map(({ verdict }) => verdict === "needs_approval")),
      inFloor(functionId, where.namespace ?? where.implicit),
    ],
    { concurrency: 2 }
  ).pipe(
    Effect.map(([probe, floor]) => probe && floor),
    Effect.timeout(Duration.seconds(2)),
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
