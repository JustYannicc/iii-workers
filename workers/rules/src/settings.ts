// What a person can change in iii while the worker runs: whether the rules apply at all, how the
// name of whoever calls becomes a kind of caller, what happens to a call no rule answers, what may
// run while the rules are not running, and each rule's own settings. Nothing personal has a
// default here: account names and lists are filled in on the engine.
import { Effect, Schema } from "effect";
import { Answer, defineSettings, RulesNotReady } from "iii-effect";

import { CallerKindSchema, HARNESS, RuleMode } from "./rule.ts";
import {
  heldAccountWrites,
  madeUpAddresses,
  neverRun,
  outsideDocuments,
  playsFromOwnStorage,
  readsGoAhead,
} from "./rules/index.ts";

/** The answer for one kind of caller when no rule has one. */
const Fallback = (
  answer: typeof Answer.Type,
  title: string,
  description: string
) =>
  Answer.annotate({ description, title }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(answer))
  );

/** The help for a kind of caller only the guard sees: it cannot wait, so a hold refuses too. */
const cannotWait = (call: string) =>
  `When no rule answers ${call}, continue runs it unasked, deny refuses it, and hold also refuses it, saying a person is needed.`;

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
      title: "Calling function",
      description:
        "Fit only calls made from this function, with * for any text, or leave it out to fit every call from the program.",
    })
  ),
  kind: CallerKindSchema.annotate({
    title: "Kind of caller",
    description:
      "Count the caller as an agent, an automation, a schedule (a timer or queued message), web (a web request), a program you run by hand, a worker (another of your apps), approved (a call the approval gate runs after your yes), unknown, or unidentified (no name yet).",
  }),
  worker: Schema.String.annotate({
    title: "Program name",
    description:
      "The name of the calling program this line fits, with * for any text.",
  }),
});

const Settings = Schema.Struct({
  callerKinds: Schema.Array(CallerKindLine)
    .annotate({
      title: "Who is calling",
      description:
        "Tell the rules what kind of caller a program is by the name it gives itself, with the first fitting line deciding whether its calls run unasked when no rule answers them.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(DEFAULT_CALLER_KINDS.map((line) => ({ ...line })))
      )
    ),
  lookupMilliseconds: Schema.Int.check(
    Schema.isBetween({ maximum: 3500, minimum: 100 })
  )
    .annotate({
      description:
        "How long everything looked up about one call may take together before you are asked instead.",
      title: "Longest lookup (milliseconds)",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1200))),
  mode: RuleMode.annotate({
    title: "Rules mode",
    description:
      "on applies the rules, while watch only logs what they would do and off skips them, both letting calls run unasked except agents' calls the approval gate leaves to the rules, which then wait for you.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("on" as const))),
  rules: Schema.Struct({
    "held-account-writes": heldAccountWrites.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "made-up-addresses": madeUpAddresses.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "never-run": neverRun.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "outside-documents": outsideDocuments.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "plays-from-own-storage": playsFromOwnStorage.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "reads-go-ahead": readsGoAhead.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
  })
    .annotate({
      title: "Rules",
      description: "Turn each rule on or off and choose what it covers.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  decidedByGate: Schema.Array(
    Schema.Struct({
      function: Schema.String.annotate({
        title: "Calling function",
        description:
          "Fit only calls made from this function, with * for any text.",
      }),
      worker: Schema.String.annotate({
        title: "Program name",
        description:
          "The name of the calling program this line fits, with * for any text, so a broad pattern lets more programs past every hold.",
      }),
    })
  )
    .annotate({
      title: "Callers the approval gate decides",
      description:
        "Let calls under these names past every hold, though not past a refusal, even if the approval gate was not running or never asked you, or another program took the name.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed([{ function: "harness::*", worker: HARNESS }])
      )
    ),
  runWhenRulesAway: Schema.Array(Schema.String)
    .annotate({
      title: "Functions to run while the rules are away",
      description:
        "Let these functions run for any caller with no rule asked while the rules are stopped or not answering, even ones on the never-run list, with * for any text.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  whenNoRuleApplies: Schema.Struct({
    agent: Fallback(
      "hold",
      "AI agents",
      "When no rule answers an agent's call, continue runs it unasked, deny refuses it, and hold waits for you where the approval gate can ask and refuses it elsewhere."
    ),
    // No default: unset, it follows `unknown` and `agent` (`fallbackFor` in evaluate.ts), so a
    // deployment that refuses either is not loosened. No hold either: the person was already asked.
    approved: Schema.optionalKey(
      Schema.Literals(["continue", "deny"]).annotate({
        description:
          "When no rule answers a call the approval gate runs after your yes, continue runs it, deny refuses it, and leaving this empty refuses it only where unknown callers or AI agents are refused.",
        title: "Calls you approved",
      })
    ),
    automation: Fallback(
      "continue",
      "Automations",
      cannotWait("a call from a program you list as an automation")
    ),
    program: Fallback(
      "continue",
      "Programs you run by hand",
      cannotWait("a call from a program you run by hand")
    ),
    schedule: Fallback(
      "continue",
      "Timers and queued messages",
      cannotWait("a call from a timer or a queued message")
    ),
    unidentified: Fallback(
      "deny",
      "Callers without a name yet",
      "When no rule answers a call from a program that just connected and has no name yet, continue runs it unasked, deny tells it to try again, and hold refuses it, saying a person is needed."
    ),
    // A name no line matches is held: a program picks its own name, and an observer an agent
    // created delivers as the engine. A deployment names its own workers in callerKinds.
    unknown: Fallback(
      "hold",
      "Unknown callers",
      cannotWait("a call from a program your list of callers does not name")
    ),
    web: Fallback("continue", "Web requests", cannotWait("a web request")),
    worker: Fallback(
      "continue",
      "Your other apps",
      cannotWait("a call from an app you list as a worker")
    ),
  })
    .annotate({
      title: "When no rule answers",
      description:
        "Choose for each kind of caller whether a call no rule answers runs unasked, is refused, or is held for you, which also refuses it when the caller cannot wait.",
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
