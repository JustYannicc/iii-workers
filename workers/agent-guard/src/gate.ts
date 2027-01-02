// approval-gate, as the guard needs it: a function classified `asks` goes on to the gate only while
// the gate would hold it for the person, or while they approved it for that chat, since the gate in
// mode full lets through anything else.
// The guard asks the gate's own probe (approval::evaluate) at each such call, so what decides is
// the configuration the gate runs, not what is stored: a stored floor the gate refused to load
// holds nothing. Classifying `asks` writes the gate's stored always_ask, which the gate reloads.
import { Duration, Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { GateUnavailable } from "./contracts.ts";
import { inventoryMatcher } from "./globs.ts";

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

export const setEntry = defineFunction({
  description: "Replaces a configuration entry's value.",
  id: "configuration::set",
  input: Schema.Struct({ id: Schema.String, value: Schema.Json }),
  output: Schema.Json,
});

export const decodeFloor = Schema.decodeUnknownOption(Floor);
export const decodeEntry = Schema.decodeUnknownOption(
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

/** What approval-gate pinned at its start, and whether it runs what is stored beside it. */
const pinnedFloor = defineFunction({
  description: "What approval-gate pinned at its start.",
  id: "approval::pinned",
  input: Schema.Struct({}),
  output: Schema.Struct({
    pinned: Schema.Boolean,
    never: Schema.Array(Schema.String),
    always_ask: Schema.Array(Schema.String),
    always_judge: Schema.optionalKey(Schema.Array(Schema.String)),
    policy: Schema.optionalKey(Schema.NullOr(Schema.Json)),
    stored_entry_refused: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

/** The gate's inline rules as its entry stores them: a pattern, `!` before one it denies. */
const Rules = Schema.Struct({
  rules: Schema.Array(
    Schema.Union([
      Schema.String,
      Schema.Struct({ action: Schema.String, function: Schema.String }),
    ])
  ),
});
const decodeRules = Schema.decodeUnknownOption(Rules);

/** What the gate asks its policy function about, by the arguments of each call. */
const Judged = Schema.Struct({
  always_judge: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
});
const decodeJudged = Schema.decodeUnknownOption(Judged);
/** A policy the gate asks about nothing but its always_judge list. */
const isForItsListOnly = Schema.is(
  Schema.Struct({ judged_only: Schema.Literal(true) })
);

/** What the person decided for one session, as the gate keeps it. */
const sessionSettings = defineFunction({
  description: "approval-gate's settings for a session.",
  id: "approval::get-settings",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({
    settings: Schema.Struct({
      approved_always: Schema.Array(
        Schema.Struct({
          function_id: Schema.String,
          namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
        })
      ),
    }),
  }),
});

/** The session agent-guard::functions asks the gate for: a fresh one, on the gate's defaults. */
export const PAGE_SESSION = "agent-guard-page";

export const readGate = Effect.gen(function* read() {
  const { id } = yield* call(gateEntry, {});
  const { value } = yield* call(getEntry, { id, raw: true });
  return { id, value: value ?? null };
});

/** Where a call runs, as the harness gives it: its namespace, and where a call naming none goes. */
export interface Where {
  readonly namespace: string | undefined;
  readonly implicit: string | undefined;
  /** For a server hold, an earlier grant in this chat cannot replace this call's approval. */
  readonly eachTime?: boolean;
}

/** Whether the gate's stored floor puts a function in always_ask and not in never. */
export type Floored = (
  functionId: string,
  namespace: string | undefined
) => boolean;

const NOTHING_FLOORED: Floored = () => false;

/**
 * The gate's stored floor, prepared once for any number of functions. A gate or an entry that does
 * not answer in time, or does not decode, holds nothing.
 */
export const storedFloor: Effect.Effect<Floored, never, IIIWorker> =
  readGate.pipe(
    Effect.map(({ value }): Floored => {
      const floor = decodeFloor(value);
      if (floor._tag === "None") {
        return NOTHING_FLOORED;
      }
      const asks = inventoryMatcher(floor.value.always_ask ?? []);
      const never = inventoryMatcher(floor.value.never ?? []);
      return (functionId, namespace) =>
        asks(functionId, namespace) !== undefined &&
        never(functionId, namespace) === undefined;
    }),
    Effect.timeout(Duration.seconds(2)),
    Effect.orElseSucceed(() => NOTHING_FLOORED)
  );

/** Whether the gate is known to hold a function without asking about it. No answer but yes counts. */
export type SurelyHeld = (
  functionId: string,
  namespace: string | undefined
) => boolean;

const NOTHING_SURE: SurelyHeld = () => false;

const DEFAULT_NAMESPACE = "default";

/** A pattern the gate may read differently: it expands variables, and splits off a namespace. */
const readsAlike = (pattern: string) =>
  !(pattern.includes("/") || pattern.includes("${"));

/** What the gate refuses an agent before it looks at always_ask, whatever that names. */
const CONFIGURATION_WRITES: ReadonlySet<string> = new Set([
  "configuration::ensure",
  "configuration::migrate",
  "configuration::register",
  "configuration::set",
]);
const refusedAnyway = (functionId: string) =>
  functionId.startsWith("approval::") || CONFIGURATION_WRITES.has(functionId);

const deniedBy = (rule: (typeof Rules.Type)["rules"][number]) => {
  if (Schema.is(Schema.String)(rule)) {
    return rule.startsWith("!") ? [rule.slice(1)] : [];
  }
  return rule.action === "allow" ? [] : [rule.function];
};

/**
 * What the gate surely holds, for a list of over a thousand functions, since it answers one probe
 * at a time. A function is on it only when always_ask names it both where the gate pinned it, so it
 * holds whatever the gate has loaded of its entry, and in that entry, which `gateHolds` goes by; and
 * when no `never` and no rule that denies names it, nor always_judge, since the policy function may
 * refuse what is on that list. Nothing is sure when the gate pinned no floor, did not take its entry,
 * asks a policy function about more than that list, or has a pattern it may read differently. What
 * is not on it may be held all the same: the gate is asked.
 */
export const surelyHeld: Effect.Effect<SurelyHeld, never, IIIWorker> =
  Effect.all([call(pinnedFloor, {}), readGate], { concurrency: 2 }).pipe(
    Effect.map(([pin, { value }]): SurelyHeld => {
      const stored = decodeFloor(value);
      const rules = decodeRules(value);
      const judged = decodeJudged(value);
      const policy = pin.policy ?? null;
      if (
        !pin.pinned ||
        (pin.stored_entry_refused ?? null) !== null ||
        !(policy === null || isForItsListOnly(policy)) ||
        stored._tag === "None" ||
        rules._tag === "None" ||
        judged._tag === "None"
      ) {
        return NOTHING_SURE;
      }
      const mayRefuse = [
        ...pin.never,
        ...(stored.value.never ?? []),
        ...rules.value.rules.flatMap(deniedBy),
        ...(pin.always_judge ?? []),
        ...(judged.value.always_judge ?? []),
      ];
      const asking = stored.value.always_ask ?? [];
      if (![...mayRefuse, ...asking, ...pin.always_ask].every(readsAlike)) {
        return NOTHING_SURE;
      }
      const inDoubt = inventoryMatcher(mayRefuse);
      const pinned = inventoryMatcher(pin.always_ask);
      const named = inventoryMatcher(asking);
      return (functionId, namespace) =>
        namespace === DEFAULT_NAMESPACE &&
        !refusedAnyway(functionId) &&
        inDoubt(functionId, namespace) === undefined &&
        pinned(functionId, namespace) !== undefined &&
        named(functionId, namespace) !== undefined;
    }),
    Effect.timeout(Duration.seconds(5)),
    Effect.orElseSucceed(() => NOTHING_SURE)
  );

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

/**
 * Whether the person chose "Approve always" for exactly this function in this session, where the
 * call runs. Only a decider writes that grant. One stored without a namespace covers only a call
 * that goes where a call naming none goes, as in the gate. A gate that does not say so has none,
 * and agent-guard::functions' own session is no chat anybody approved something for.
 */
const approvedAlways = (functionId: string, where: Where, session: string) => {
  if (session === PAGE_SESSION) {
    return Effect.succeed(false);
  }
  return call(
    sessionSettings,
    { session_id: session },
    { timeout: Duration.seconds(2) }
  ).pipe(
    Effect.map(({ settings }) => {
      const runsIn = where.namespace ?? where.implicit;
      return settings.approved_always.some(
        (grant) =>
          grant.function_id === functionId &&
          runsIn !== undefined &&
          (grant.namespace ?? where.implicit) === runsIn
      );
    }),
    Effect.orElseSucceed(() => false)
  );
};

/**
 * How long the gate may take to say it. It reads the chat's mode first, for which it gives itself up
 * to three seconds on a busy machine: without its answer the guard refuses what should have asked.
 */
const HOLDS_WITHIN = Duration.seconds(4);

/**
 * Whether a call of this function goes on only by the person's yes in `session`. The gate's floor
 * must put it in always_ask, which no allow rule lifts (the probe sees no arguments, so an allow
 * rule constrained on them could let the real call through where the probe held it), and its
 * probe, as it runs now, must say either that it would hold the call, or that it would allow it
 * while the person chose "Approve always" for it in this session. An allow for any other reason,
 * a deny, no gate or no answer: the guard refuses the call. `floor` is the gate's stored floor,
 * read at each call unless the caller asks about many functions and hands over one read.
 */
export const gateAnswer = (
  functionId: string,
  where: Where,
  session: string,
  floor: Effect.Effect<Floored, never, IIIWorker> = storedFloor
) =>
  Effect.all(
    [
      call(evaluate, probeOf(functionId, where, session), {
        timeout: HOLDS_WITHIN,
      }).pipe(
        Effect.flatMap(({ verdict }) =>
          verdict === "allow"
            ? approvedAlways(functionId, where, session).pipe(
                Effect.map((yes) =>
                  yes && where.eachTime === true ? ("earlier" as const) : yes
                )
              )
            : Effect.succeed(verdict === "needs_approval")
        )
      ),
      floor,
    ],
    { concurrency: 2 }
  ).pipe(
    Effect.map(([probe, floored]) =>
      floored(functionId, where.namespace ?? where.implicit) ? probe : false
    ),
    Effect.timeout(HOLDS_WITHIN),
    Effect.orElseSucceed(() => false)
  );

export const gateHolds = (...args: Parameters<typeof gateAnswer>) =>
  gateAnswer(...args).pipe(Effect.map((answer) => answer === true));

/**
 * Adds exact ids to the gate's always_ask, keeping the rest of its entry as stored. An entry whose
 * lists cannot be read is left alone: taken for empty, they would be written back without what they
 * hold. So is one that holds nothing at all: the gate may still run what it loaded before. iii
 * writes an entry whole and cannot be told to write only if nobody else did meanwhile, so a change
 * made between this read and this write is lost. The gate's own hook keeps agents from this; the
 * guard's list denies `agent-guard::classify` to them too.
 */
export const holdInGate = (ids: readonly string[]) =>
  Effect.gen(function* hold() {
    const { id, value } = yield* readGate;
    const entry = decodeEntry(value);
    const floor = decodeFloor(value);
    if (entry._tag === "None" || floor._tag === "None") {
      return yield* new GateUnavailable({
        reason:
          "the guard cannot read the lists in the gate's stored settings, so nothing was changed there",
      });
    }
    const current = floor.value.always_ask ?? [];
    const added = ids.filter((each) => !current.includes(each));
    if (added.length === 0) {
      return [];
    }
    yield* call(setEntry, {
      id,
      value: { ...entry.value, always_ask: [...current, ...added] },
    });
    return added;
  }).pipe(
    Effect.catchTag("CallFailed", ({ message }) =>
      Effect.fail(new GateUnavailable({ reason: message }))
    )
  );
