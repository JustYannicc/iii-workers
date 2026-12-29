// The guard: with `guard()` provided, every function `serve` offers asks the rules
// (`rules::decide`) after its input decoded and before its handler runs, and runs only on
// `continue`. Without it nothing is asked. What leaves for the rules is the function, the caller
// as the engine named it, the facts the function states, and its input and the call's metadata as
// guard-view.ts lets the rules see them: every credential replaced.
import { Context, Duration, Effect, Layer, Option, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "evlog/effect";

import { call } from "./call.ts";
import { sureCaller } from "./caller.ts";
import { defineFunction, Facts } from "./contract.ts";
import type { AnySpec, GuardFacts } from "./contract.ts";
import { nameOf } from "./errors.ts";
import type { CallFailed } from "./failures.ts";
import { visible } from "./guard-view.ts";
import { CurrentInvocation, IIIWorker } from "./service.ts";
import { entryId, getEntry } from "./settings-entry.ts";
import { Denied, Held, RulesUnavailable } from "./wire.ts";
import type { CallerUnanswered } from "./wire.ts";

/** What the rules say about one call. */
export const Answer = Schema.Literals(["continue", "deny", "hold"]).annotate({
  description:
    "continue: the call runs. deny: it is refused. hold: a person has to decide; the guard cannot wait, so it refuses the call.",
});

export const DecideInput = Schema.Struct({
  caller: Schema.Struct({
    function: Schema.optionalKey(
      Schema.String.annotate({
        description: "The function the call was made from.",
      })
    ),
    observer: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The observer that delivered the call: a cron tick, a queue message, a web request.",
      })
    ),
    worker: Schema.optionalKey(
      Schema.String.annotate({
        description: "The calling worker's name, as the engine gives it.",
      })
    ),
  }).annotate({ description: "Who called, as the engine named it." }),
  facts: Facts.annotate({
    description: "What the function states about this call.",
  }),
  function: Schema.String.annotate({
    description: "The function about to run.",
  }),
  input: Schema.Json.annotate({
    description:
      "Its input as its own schema decoded it, every credential replaced by [REDACTED].",
  }),
  metadata: Schema.optionalKey(
    Schema.Json.annotate({
      description:
        "What the caller attached beside the input (the agent harness puts its session here), credentials replaced the same way.",
    })
  ),
});

export const Decision = Schema.Struct({
  decision: Answer,
  evaluated: Schema.Array(Schema.String).annotate({
    description: "Every rule asked, with its answer: rule:answer.",
  }),
  reason: Schema.String.annotate({
    description: "Why, in words a person reads.",
  }),
  rule: Schema.optionalKey(
    Schema.String.annotate({
      description: "The rule whose answer decided, if one did.",
    })
  ),
  sentence: Schema.optionalKey(
    Schema.String.annotate({
      description: "That rule's sentence, as a person wrote it.",
    })
  ),
});

/** The rules cannot answer yet: their stored settings have not been read since they started. */
export class RulesNotReady extends Schema.TaggedError<RulesNotReady>()(
  "RulesNotReady",
  {
    reason: Schema.String,
  }
) {}

/** The question the guard asks before every guarded call. A rules worker serves it. */
export const decide = defineFunction({
  description:
    "Answers continue, deny or hold for one call that is about to run. The guard of every guarded function asks it; asking changes nothing.",
  error: RulesNotReady,
  guard: {
    unguarded: "It is the guard's own question; asking it runs nothing.",
  },
  id: "rules::decide",
  input: DecideInput,
  output: Decision,
  readOnly: true,
});

export interface GuardOptions {
  /** How long to wait for `rules::decide` before treating the rules as away. Default 2 seconds. */
  readonly timeout?: Duration.Input;
  /**
   * The rules worker's settings entry. When the rules are away, the guard reads its
   * `runWhenRulesAway` there (the engine serves settings while the rules worker is stopped).
   * Unset, the guard finds it as the deployment names it: the name Compose gives it beside this
   * worker's own entry (`default-rules` beside `default-smart-home`), then `rules`.
   */
  readonly rulesEntry?: string;
}

interface GuardPolicy {
  readonly timeout: Duration.Duration;
  readonly rulesEntry: string | undefined;
}

const RULES_WORKER = "rules";

/**
 * What the guard decided for the call a handler is running: the answer and, when one rule's answer
 * decided, that rule. A handler only runs on `continue`, so `decision` is always `continue` there.
 * `rule` is absent when no rule decided: a default for the kind of caller, the rules switched off,
 * a call approval-gate decided that a rule would hold, or the rules away and the function listed in
 * `runWhenRulesAway`.
 */
export interface GuardDecision {
  readonly decision: typeof Answer.Type;
  readonly rule?: string;
}

/**
 * The guard's verdict on the current call, for its handler: `serve` provides it around every
 * handler, `undefined` when nothing was asked (no `guard()` provided, or the function unguarded).
 * A handler that should run only where one rule lets it through reads it with `yield* GuardVerdict`.
 */
export const GuardVerdict = Context.Reference<GuardDecision | undefined>(
  "iii-effect/GuardVerdict",
  { defaultValue: constUndefined }
);

/** Whether, and how, the functions `serve` offers ask the rules. Absent: they do not. */
export const Guarding = Context.Reference<GuardPolicy | undefined>(
  "iii-effect/Guarding",
  {
    defaultValue: constUndefined,
  }
);

/**
 * Turn the guard on for every `serve` below it: each call asks `rules::decide` first. Provide it
 * beside the worker's other layers: `serve(...).pipe(Layer.provide(guard()), Layer.provide(worker))`.
 */
export const guard = (options: GuardOptions = {}): Layer.Layer<never> =>
  Layer.succeed(Guarding, {
    rulesEntry: options.rulesEntry,
    timeout: Duration.fromInputUnsafe(options.timeout ?? "2 seconds"),
  });

const escaped = (text: string) =>
  text.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&");

/** Whether `id` matches one of `patterns`, in which `*` stands for any run of characters. */
export const functionMatches = (
  patterns: readonly string[],
  id: string
): boolean =>
  patterns.some((pattern) =>
    new RegExp(`^${pattern.split("*").map(escaped).join(".*")}$`, "su").test(id)
  );

/** The codes that say the rules are not there to answer, rather than that something is wrong. */
const AWAY = new Set(["function_not_found", "TIMEOUT", "interrupted"]);

const RulesSettings = Schema.Struct({
  runWhenRulesAway: Schema.Array(Schema.String),
});
const decodeAway = Schema.decodeUnknownOption(RulesSettings);

/**
 * Where the rules' settings may be, in order: the entry the guard was told, else the name Compose
 * gives the rules worker beside this worker's own entry (`III_CONFIG_NAME` is `<prefix><worker>`,
 * so the rules' is `<prefix>rules`), then `rules`.
 */
const rulesEntries = (policy: GuardPolicy) =>
  Effect.gen(function* findRulesEntries() {
    if (policy.rulesEntry !== undefined) {
      return [policy.rulesEntry];
    }
    const worker = yield* IIIWorker;
    const own = yield* entryId(worker.name);
    const named =
      own !== worker.name && own.endsWith(worker.name)
        ? `${own.slice(0, own.length - worker.name.length)}${RULES_WORKER}`
        : RULES_WORKER;
    return named === RULES_WORKER ? [RULES_WORKER] : [named, RULES_WORKER];
  });

/** The rules' settings: the first of `ids` that exists. `undefined` when none could be read. */
const rulesSettings = (policy: GuardPolicy, ids: readonly string[]) =>
  Effect.gen(function* readRulesSettings() {
    let found: unknown;
    for (const id of ids) {
      const read = yield* Effect.result(
        call(getEntry, { id, raw: true }, { timeout: policy.timeout })
      );
      if (read._tag === "Success") {
        found = read.success.value;
        break;
      }
      // Only a missing entry sends the guard to the next name; anything else loosens nothing.
      if (read.failure.code !== "NOT_FOUND") {
        break;
      }
    }
    return found;
  });

/** Whether `id` is listed in the rules' `runWhenRulesAway`, read from their settings entry. */
const loosened = (policy: GuardPolicy, id: string) =>
  rulesEntries(policy).pipe(
    Effect.flatMap((ids) => rulesSettings(policy, ids)),
    Effect.map((value) =>
      Option.match(decodeAway(value), {
        onNone: () => false,
        onSome: ({ runWhenRulesAway }) => functionMatches(runWhenRulesAway, id),
      })
    )
  );

const elapsed = (since: number) =>
  Math.round((performance.now() - since) * 100) / 100;

/** The rules' answer, or why there is none: away (may loosen) or unreadable (never loosens). */
type Asked =
  | { readonly _tag: "answered"; readonly decision: typeof Decision.Type }
  | { readonly _tag: "away"; readonly code: string }
  | { readonly _tag: "unreadable"; readonly code: string };

const askedOf = (failure: RulesNotReady | CallFailed): Asked => {
  if (failure._tag === "RulesNotReady") {
    return { _tag: "away", code: "not_ready" };
  }
  return AWAY.has(failure.code)
    ? { _tag: "away", code: failure.code }
    : { _tag: "unreadable", code: failure.code };
};

/** What the rules may see of this call. */
const question = (spec: AnySpec, input: unknown, facts: GuardFacts) =>
  Effect.gen(function* buildQuestion() {
    const invocation = yield* CurrentInvocation;
    const encoded = yield* Schema.encodeUnknownEffect(spec.json.input)(
      input
    ).pipe(Effect.orDie);
    const caller = invocation?.caller;
    // A caller whose connection is not recognised goes to the rules without a name: they have an
    // answer for a call that names nobody. One the engine does not answer for is not that, and
    // their refusal would read as final, so the call fails as one to make again.
    const { name, recognition } = yield* sureCaller(spec);
    const worker = recognition === "recognised" ? name : undefined;
    return {
      caller: {
        ...(worker === undefined ? {} : { worker }),
        ...(caller?.function === undefined
          ? {}
          : { function: caller.function }),
        ...(invocation?.observer === undefined
          ? {}
          : { observer: invocation.observer }),
      },
      facts,
      function: spec.id,
      input: visible(encoded, input),
      ...(invocation?.metadata === undefined
        ? {}
        : { metadata: visible(invocation.metadata) }),
    };
  });

const hint = (spec: AnySpec) =>
  spec.guarding?.refusalHint === undefined
    ? ""
    : ` ${spec.guarding.refusalHint}`;

const refusal = (spec: AnySpec, decision: typeof Decision.Type) => {
  const named =
    decision.rule === undefined
      ? `: ${decision.reason}.`
      : ` by the rule ${decision.rule}: ${decision.sentence ?? ""} Here: ${decision.reason}.`;
  return decision.decision === "deny"
    ? new Denied({ message: `${spec.id} refused${named}${hint(spec)}` })
    : new Held({
        message: `${spec.id} stopped for a person${named} The guard cannot wait for an answer, so the call is refused: an agent asking for it waits for the person in approval-gate, or the rule's settings can change.${hint(spec)}`,
      });
};

/** Why the rules gave no answer, as the caller reads it. */
const unanswered = (
  spec: AnySpec,
  asked: { readonly _tag: string; readonly code: string }
) =>
  asked._tag === "away"
    ? `${spec.id} refused: the rules are not answering (${asked.code}), and every guarded function is refused until they are back, except those listed in runWhenRulesAway.`
    : `${spec.id} refused: the rules answered something the guard cannot read (${asked.code}).`;

/** The verdict of a call that runs because the rules are away and it is listed: no rule decided. */
const continuedAway: GuardDecision = { decision: "continue" };

const ask = (
  spec: AnySpec,
  policy: GuardPolicy,
  input: unknown
): Effect.Effect<
  GuardDecision,
  CallerUnanswered | Denied | Held | RulesUnavailable,
  IIIWorker | EvlogLogger
> =>
  Effect.gen(function* askTheRules() {
    const started = performance.now();
    const log = yield* EvlogLogger;
    // A function whose facts throw has a bug: it dies as one, naming no value of its input. The
    // thrown value is dropped, not kept as a cause: its message may quote the input.
    const stated = yield* Effect.sync(
      (): GuardFacts => spec.guarding?.facts(input) ?? {}
    ).pipe(
      Effect.catchDefect((error) =>
        Effect.die(
          new Error(
            `${spec.id}: its facts for the rules threw ${nameOf(error)}`
          )
        )
      )
    );
    // A contract that does not say whether the call writes is read from `readOnly`, as the gate's
    // policy reads it from the engine: a function that does not say it only reads counts as a write.
    const facts: GuardFacts = {
      ...stated,
      effect: stated.effect ?? (spec.readOnly === true ? "read" : "write"),
    };
    const asked = yield* call(decide, yield* question(spec, input, facts), {
      timeout: policy.timeout,
    }).pipe(
      Effect.match({
        onFailure: askedOf,
        onSuccess: (decision): Asked => ({ _tag: "answered", decision }),
      })
    );

    if (asked._tag !== "answered") {
      const runs = asked._tag === "away" && (yield* loosened(policy, spec.id));
      const why = unanswered(spec, asked);
      log.set({
        guard: {
          away: asked.code,
          decision: runs ? "continue" : "refuse",
          ms: elapsed(started),
          reason: runs
            ? "the rules are not answering; listed in runWhenRulesAway"
            : why,
        },
      });
      return runs
        ? continuedAway
        : yield* new RulesUnavailable({ message: why + hint(spec) });
    }

    const { decision } = asked;
    log.set({
      guard: {
        decision: decision.decision,
        evaluated: decision.evaluated,
        ms: elapsed(started),
        reason: decision.reason,
        ...(decision.rule === undefined ? {} : { rule: decision.rule }),
      },
    });
    if (decision.decision !== "continue") {
      return yield* refusal(spec, decision);
    }
    const verdict: GuardDecision =
      decision.rule === undefined
        ? { decision: decision.decision }
        : { decision: decision.decision, rule: decision.rule };
    return verdict;
  });

/**
 * What runs between a call's decoding and its handler: nothing without a policy, a note on the
 * event for a function declared unguarded, the question to the rules otherwise. It answers the
 * verdict the handler sees as `GuardVerdict`: `undefined` when nothing was asked.
 */
export const admission = (
  spec: AnySpec,
  policy: GuardPolicy | undefined
): ((
  input: unknown
) => Effect.Effect<
  GuardDecision | undefined,
  CallerUnanswered | Denied | Held | RulesUnavailable,
  IIIWorker | EvlogLogger
>) => {
  if (policy === undefined) {
    return () => Effect.succeed(undefined);
  }
  const unguarded = spec.guarding?.unguarded;
  if (unguarded !== undefined) {
    return () =>
      Effect.gen(function* noteUnguarded() {
        const log = yield* EvlogLogger;
        log.set({ guard: { unguarded } });
      }).pipe(Effect.andThen(Effect.succeed(undefined)));
  }
  return (input) => ask(spec, policy, input);
};
