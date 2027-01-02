// What a rule is: a function with a sentence a person reads, the functions it looks at, its
// parameters as settings, examples that run as its tests, and one answer per call: continue,
// deny, hold, or skip when the call is not its business.
import { Effect, Predicate, Schema } from "effect";
import { defineFunction, Facts } from "iii-effect/contract";
import type { GuardFacts } from "iii-effect/contract";

/** The kinds of caller a rule can tell apart. Worked out from the caller's name by a setting. */
export const CallerKindSchema = Schema.Literals([
  "agent",
  "approved",
  "automation",
  "schedule",
  "web",
  "program",
  "worker",
  "unknown",
  "unidentified",
]).annotate({
  description:
    "Who is asking. agent: an AI model acting (through the agent harness, or from outside through MCP). approved: iii's approval-gate itself, running a call from outside the chats that a person said yes to; it fits only a call that carries the gate's own session. schedule: a timer or a queued message. web: a web request. program: something a person ran by hand. worker: another of our apps, for lines that name one (a name no line matches is unknown, which by default is held). automation: an automation (none is named yet). unknown: a caller none of the names fit. unidentified: a caller with no name yet, only right after it connects.",
});
export type CallerKind = typeof CallerKindSchema.Type;

/** The agent harness's worker name: its calls are approval-gate's to decide. */
export const HARNESS = "harness";

/** approval-gate's worker name: it runs a call from outside iii's chats itself, after the yes. */
export const APPROVAL_GATE = "approval-gate";
/** The call metadata approval-gate stamps on such a call: a session of that one call's own. */
const APPROVAL_SESSION = "__approval_session";
/** What the agent harness stamps; approval-gate's own call never carries it. */
const HARNESS_SESSION = "__harness_session";

/**
 * Whether a call says it is one approval-gate runs after a person's yes: the gate's session on it,
 * and not the harness's too. Never an observer's delivery: whoever creates an observer writes the
 * metadata of what it delivers. The engine calls for an observer in its own name, not the gate's,
 * so this holds even should that change. Who called is for whoever asks to check.
 */
export const saysApproved = (question: {
  readonly caller: { readonly observer?: string | undefined };
  readonly metadata?: Schema.Json | undefined;
}): boolean => {
  const { caller, metadata } = question;
  return (
    caller.observer === undefined &&
    Predicate.hasProperty(metadata, APPROVAL_SESSION) &&
    Predicate.isString(metadata[APPROVAL_SESSION]) &&
    metadata[APPROVAL_SESSION] !== "" &&
    !Predicate.hasProperty(metadata, HARNESS_SESSION)
  );
};

/** Who is asking, in words, for the settings form and for the reasons a person reads. */
export const WHO: Record<CallerKind, string> = {
  agent: "an AI agent",
  approved: "approval-gate, running what a person approved",
  automation: "an automation",
  program: "a program a person ran",
  schedule: "a timer or a queued message",
  unidentified: "a caller with no name yet",
  unknown: "a caller none of the names in callerKinds fit",
  web: "a web request",
  worker: "another of our apps",
};

/** What the conversation says of the web addresses a call would open. */
export const AddressFindingSchema = Schema.Literals([
  "fine",
  "body",
  "chat",
  "code",
  "encoded",
  "hidden",
  "long",
  "outside",
  "run",
  "scheme",
  "site",
  "unread",
]);
export type AddressFinding = typeof AddressFindingSchema.Type;

/** What Google says of who reads the document a call would write into. */
export const DocumentFindingSchema = Schema.Literals([
  "fine",
  "anyone",
  "stranger",
  "unsaid",
]);
export type DocumentFinding = typeof DocumentFindingSchema.Type;

/** What was looked up about an agent's call before the rules were asked. */
export const LookedSchema = Schema.Struct({
  address: Schema.optionalKey(
    AddressFindingSchema.annotate({
      description:
        "fine: the agent packed nothing into the address. body: the request sends more than an address. code, encoded, long, run: what it packed in. site: much made up on one site. chat: much made up in all. hidden: a credential stands in the request, and the rules never see one. outside: the call comes from no conversation iii has. scheme: no web address. unread: the conversation could not be read.",
    })
  ),
  document: Schema.optionalKey(
    DocumentFindingSchema.annotate({
      description:
        "fine: the account's own, or one it edited before. anyone: open to anyone with the link. stranger: somebody else's or a shared drive's, never edited. unsaid: Google does not say who reads it.",
    })
  ),
});
export type Looked = typeof LookedSchema.Type;

/** What a rule is told about one call. */
export const RuleCallSchema = Schema.Struct({
  caller: Schema.Struct({
    function: Schema.optionalKey(Schema.String),
    kind: CallerKindSchema,
    observer: Schema.optionalKey(Schema.String),
    worker: Schema.optionalKey(Schema.String),
  }),
  facts: Facts,
  function: Schema.String,
  input: Schema.Json.annotate({
    description: "The call's input, every credential replaced by [REDACTED].",
  }),
  looked: Schema.optionalKey(
    LookedSchema.annotate({
      description:
        "What was looked up about an agent's call; absent when nothing was, as for any other caller.",
    })
  ),
});
export type RuleCall = typeof RuleCallSchema.Type;

export const RuleAnswerKind = Schema.Literals([
  "continue",
  "deny",
  "hold",
  "skip",
]).annotate({
  description:
    "continue: let it run. deny: refuse it. hold: a person decides. skip: this call is not this rule's business.",
});

export const RuleAnswerSchema = Schema.Struct({
  answer: RuleAnswerKind,
  reason: Schema.String.annotate({
    description:
      "Why, in plain words. Goes to the caller on deny and to the person on hold.",
  }),
});
export type RuleAnswer = typeof RuleAnswerSchema.Type;

export const continues = (reason: string): RuleAnswer => ({
  answer: "continue",
  reason,
});
export const denies = (reason: string): RuleAnswer => ({
  answer: "deny",
  reason,
});
export const holds = (reason: string): RuleAnswer => ({
  answer: "hold",
  reason,
});
export const skips: RuleAnswer = {
  answer: "skip",
  reason: "not about this call",
};

export const RuleMode = Schema.Literals(["on", "watch", "off"]);

/** The parameters every rule has: which functions it looks at, and whether its answer counts. */
const baseParams = (
  functions: readonly string[],
  functionsMean: string,
  modeMeans: string
) => ({
  functions: Schema.Array(Schema.String)
    .annotate({ description: functionsMean, title: "Functions it checks" })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([...functions]))),
  mode: RuleMode.annotate({
    title: "Mode",
    description: modeMeans,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("on" as const))),
});

/** One call a rule's author expects an answer to, written so a person can check the rule. */
export interface Example<P> {
  /** The example in words: what happens to the call, with the default settings for the rest. */
  readonly says: string;
  readonly call: {
    readonly function: string;
    readonly kind: CallerKind;
    /** The call's input, for a rule that reads it; `{}` when absent. */
    readonly input?: Schema.Json;
  } & GuardFacts &
    Looked;
  /** Parameters the example sets; the rest keep their defaults. */
  readonly settings?: Partial<P>;
  readonly expect: RuleAnswer["answer"];
}

/** The parameters every rule has, beside its own. */
export interface BaseParams {
  readonly functions: readonly string[];
  readonly mode: typeof RuleMode.Type;
}

/**
 * Declare a rule. `functions` is the default of the functions it looks at; `params` are its own
 * settings, each with a default and a description a person reads.
 */
export const defineRule = <const F extends Schema.Struct.Fields>(rule: {
  readonly id: string;
  /** The rule's label in the settings form, and the one sentence of help under it. */
  readonly title: string;
  readonly help: string;
  readonly sentence: string;
  readonly functions: readonly string[];
  /** What its `functions` setting means for this rule, in words the settings form shows. */
  readonly functionsMean: string;
  /** What each `mode` does to the calls this rule is about, in words the settings form shows. */
  readonly modeMeans: string;
  readonly params: F;
  readonly examples: readonly Example<Schema.Struct.Type<F> & BaseParams>[];
  readonly decide: (
    call: RuleCall,
    params: Schema.Struct.Type<F> & BaseParams
  ) => RuleAnswer;
}) => {
  if (!/^[a-z][a-z0-9-]*$/u.test(rule.id)) {
    throw new Error(`rule id ${rule.id}: lowercase letters, digits and dashes`);
  }
  // Its default (every parameter at its own default) is given where the settings are built.
  const params = Schema.Struct({
    ...baseParams(rule.functions, rule.functionsMean, rule.modeMeans),
    ...rule.params,
  }).annotate({
    description: rule.help,
    title: rule.title,
  });
  return {
    contract: defineFunction({
      title: rule.title,
      description: `Rule: ${rule.sentence} Answers continue, deny, hold or skip for one call that is about to run; rules::decide asks it, and asking changes nothing.`,
      guard: {
        unguarded:
          "A rule only answers; the guard asks rules::decide, which asks it.",
      },
      id: `rules::${rule.id}`,
      input: RuleCallSchema,
      output: RuleAnswerSchema,
      readOnly: true,
    }),
    decide: rule.decide,
    examples: rule.examples,
    id: rule.id,
    params,
    sentence: rule.sentence,
  };
};

/** A rule as a function, `rules::<id>`, whatever the rule. */
export type RuleContract = ReturnType<typeof defineRule>["contract"];
