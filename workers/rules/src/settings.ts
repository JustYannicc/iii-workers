// What a person can change in iii while the worker runs: whether the rules apply at all, how the
// name of whoever calls becomes a kind of caller, what happens to a call no rule answers, what may
// run while the rules are not running, and each rule's own settings. Nothing personal has a
// default here: account names and lists are filled in on the engine.
import { Effect, Schema } from "effect";
import { Answer, defineSettings, RulesNotReady } from "iii-effect";

import { CallerKindSchema, HARNESS, RuleMode, WHO } from "./rule.ts";
import type { CallerKind } from "./rule.ts";
import {
  heldAccountWrites,
  neverRun,
  playsFromOwnStorage,
  readsGoAhead,
} from "./rules/index.ts";

const Fallback = (kind: CallerKind, answer: typeof Answer.Type, note = "") =>
  Answer.annotate({
    description: `A call from ${WHO[kind]} that no rule answers.${note}`,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(answer)));

/** How the engine's caller names map to kinds of caller; the first line that fits decides. */
export const DEFAULT_CALLER_KINDS = [
  { kind: "agent", worker: "harness" },
  { kind: "agent", worker: "mcp-server" },
  // What mcp-apps forwards comes from an MCP host's model. Matched by the function, whatever the
  // forwarding worker is named; it comes before the line that makes our own workers "worker".
  { function: "mcp-apps::mcp", kind: "agent", worker: "*" },
  { kind: "web", worker: "http" },
  { kind: "schedule", worker: "queue" },
  { kind: "schedule", worker: "cron" },
  { function: "cron::*", kind: "schedule", worker: "iii-engine" },
  { kind: "program", worker: "iii-workers-call-*" },
] as const;

const CallerKindLine = Schema.Struct({
  function: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Only when the call comes from this function; a timer's tick comes from cron::on-tick. * stands for any run of characters.",
    })
  ),
  kind: CallerKindSchema,
  worker: Schema.String.annotate({
    description:
      "The name of the program making the call. * stands for any run of characters.",
  }),
});

const Settings = Schema.Struct({
  callerKinds: Schema.Array(CallerKindLine)
    .annotate({
      description:
        "How the rules tell who is asking, from the name of the program making the call. Checked top to bottom; the first line that fits wins. Workers have plain names, so add a line for each of your own workers that calls guarded functions (worker: reader, kind: worker), or their calls count as unknown and are held. A program chooses its own name, and a call that passes through one of our apps counts as that app, not as whoever started it: the rules that protect something do not depend on this.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(DEFAULT_CALLER_KINDS.map((line) => ({ ...line })))
      )
    ),
  mode: RuleMode.annotate({
    description:
      "on: the rules decide. watch: nothing is stopped; the log records what the rules would have done. off: no rule is asked and nothing is stopped by the rules. For an agent, approval-gate then asks a person about every call it would have asked the rules about. While the rules are not running, the guard runs only what runWhenRulesAway lists, and approval-gate refuses every agent call it would have asked them about.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("on" as const))),
  rules: Schema.Struct({
    "held-account-writes": heldAccountWrites.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "never-run": neverRun.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "plays-from-own-storage": playsFromOwnStorage.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "reads-go-ahead": readsGoAhead.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
  })
    .annotate({ description: "Each rule's own settings, under its name." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  decidedByGate: Schema.Array(
    Schema.Struct({
      function: Schema.String.annotate({
        description:
          "The function the call comes from. * stands for any run of characters.",
      }),
      worker: Schema.String.annotate({
        description: "The name of the program making the call.",
      }),
    })
  )
    .annotate({
      description:
        "Calls approval-gate has already decided: the agent harness's. A rule that refuses still refuses them; what a rule or a default would hold goes ahead, because the gate asked a person before the call was made. If approval-gate is not running the harness does not wait for it, and a program that connects under this name is treated the same. Leave this as the harness. Emptied, an agent's call you approved in approval-gate is refused here when a rule holds it, because the guard cannot wait for you.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed([{ function: "harness::*", worker: HARNESS }])
      )
    ),
  runWhenRulesAway: Schema.Array(Schema.String)
    .annotate({
      description:
        "Functions that may run, with no rule asked, while the rules are stopped or not answering. Everything else is refused until they are back. This includes anything on the never-run list, so use exact names (mail::read), and mail::* only if every mail function may run unchecked. Only the guard reads this list; it never lets an agent's call through.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  whenNoRuleApplies: Schema.Struct({
    agent: Fallback("agent", "hold"),
    automation: Fallback("automation", "continue"),
    program: Fallback("program", "continue"),
    schedule: Fallback("schedule", "continue"),
    unidentified: Fallback(
      "unidentified",
      "deny",
      " Only right after it connects; deny tells it to try again."
    ),
    // A name no line matches is held: a program picks its own name, and an observer an agent
    // created delivers as the engine. A deployment names its own workers in callerKinds.
    unknown: Fallback("unknown", "hold"),
    web: Fallback("web", "continue"),
    worker: Fallback("worker", "continue"),
  })
    .annotate({
      description:
        "What happens to a call no rule has an answer for, by who is asking. continue: it runs. deny: it is refused. hold: a person decides. An agent's call waits for a person in approval-gate; any other call is refused, saying a person is needed.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

export type RulesSettings = typeof Settings.Type;

export const settings = defineSettings({
  description:
    "The rules: whether they apply, who is asking, what happens when no rule answers, what runs while the rules are not running, and each rule's own settings.",
  schema: Settings,
});

/**
 * The settings once the stored value has been read. Until then the defaults would answer, looser
 * than what a person set, so a decision fails with RulesNotReady: the guard counts it as the rules
 * being away, and approval-gate denies the call.
 */
export const settingsRead = Effect.gen(function* settingsAreRead() {
  if (!(yield* settings.loaded)) {
    return yield* new RulesNotReady({
      reason: "the rules have not read their settings since they started",
    });
  }
  return yield* settings.get;
});
