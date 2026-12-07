// What a person can change in iii while the worker runs: whether the rules apply at all, how the
// name of whoever calls becomes a kind of caller, what happens to a call no rule answers, what may
// run while the rules are not running, and each rule's own settings. Nothing personal has a
// default here: account names and lists are filled in on the engine.
import { Effect, Schema } from "effect";
import { Answer, defineSettings } from "iii-effect";

import { CallerKindSchema, RuleMode, WHO } from "./rule.ts";
import type { CallerKind } from "./rule.ts";
import { heldAccountWrites, neverRun } from "./rules/index.ts";

const Fallback = (kind: CallerKind, answer: typeof Answer.Type, note = "") =>
  Answer.annotate({
    description: `A call from ${WHO[kind]} that no rule answers.${note}`,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(answer)));

/** How the engine's caller names map to kinds of caller; the first line that fits decides. */
export const DEFAULT_CALLER_KINDS = [
  { kind: "agent", worker: "harness" },
  { kind: "agent", worker: "mcp-server" },
  // What the door forwards comes from an MCP host's model. Matched by the function, whatever the
  // door's worker is named; it comes before the line that makes our own workers "worker".
  { function: "door::mcp", kind: "agent", worker: "*" },
  { kind: "web", worker: "http" },
  { kind: "schedule", worker: "queue" },
  { kind: "schedule", worker: "cron" },
  { function: "cron::*", kind: "schedule", worker: "iii-engine" },
  { kind: "worker", worker: "signalbox-*" },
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
        "How the rules tell who is asking, from the name of the program making the call. Checked top to bottom; the first line that fits wins. Leave this alone unless an agent or app is being treated as the wrong kind. A program chooses its own name, and a call that passes through one of our apps counts as that app, not as whoever started it: the rules that protect something do not depend on this.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(DEFAULT_CALLER_KINDS.map((line) => ({ ...line })))
      )
    ),
  mode: RuleMode.annotate({
    description:
      "on: the rules decide. watch: nothing is stopped; the log records what the rules would have done. off: no rule is asked and nothing is stopped. In every mode, while the rules are not running, only what runWhenRulesAway lists runs.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("on" as const))),
  rules: Schema.Struct({
    "held-account-writes": heldAccountWrites.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
    "never-run": neverRun.params.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({}))
    ),
  })
    .annotate({ description: "Each rule's own settings, under its name." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  runWhenRulesAway: Schema.Array(Schema.String)
    .annotate({
      description:
        "Functions that may run, with no rule asked, while the rules are stopped or not answering. Everything else is refused until they are back. This includes anything on the never-run list, so use exact names (mail::read), and mail::* only if every mail function may run unchecked.",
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
    unknown: Fallback("unknown", "hold"),
    web: Fallback("web", "continue"),
    worker: Fallback("worker", "continue"),
  })
    .annotate({
      description:
        "What happens to a call no rule has an answer for, by who is asking. continue: it runs. deny: it is refused. hold: it is stopped for a person, which for now means refused.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

export type RulesSettings = typeof Settings.Type;

export const settings = defineSettings({
  description:
    "The rules: whether they apply, who is asking, what happens when no rule answers, what runs while the rules are not running, and each rule's own settings.",
  schema: Settings,
});
