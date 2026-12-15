// approval-gate, as the guard needs it: a function classified `asks` goes on to the gate only while
// the gate would hold it for the person, since the gate in mode full lets through anything else.
// The guard asks the gate's own probe (approval::evaluate) at each such call, so what decides is
// the configuration the gate runs, not what is stored: a stored floor the gate refused to load
// holds nothing. Classifying `asks` writes the gate's stored always_ask, which the gate reloads.
import { Duration, Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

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
const evaluate = defineFunction({
  description:
    "What approval-gate would decide for a call, without deciding it.",
  id: "approval::evaluate",
  input: Schema.Struct({
    session_id: Schema.String,
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.String),
  }),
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

/**
 * Whether the gate would hold this call for the person in `session`, as the gate runs now. An
 * allow, a deny, no gate or no answer: not held, so the guard refuses the call.
 */
export const gateHolds = (
  functionId: string,
  namespace: string,
  session: string
) =>
  call(
    evaluate,
    { function_id: functionId, namespace, session_id: session },
    {
      timeout: Duration.seconds(2),
    }
  ).pipe(
    Effect.map(({ verdict }) => verdict === "needs_approval"),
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
