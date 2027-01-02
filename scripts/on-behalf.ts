// A function that acts in a person's name keeps to `person-approval` (AGENTS.md): one that spends
// or sends to someone else runs only on the person's approval of exactly that call, and one that
// sends to the person themselves takes the recipient from their account. The contract says which
// (`onBehalf`), and the handler's source has to match it. Every function that changes something
// says which, `nobody_else` included; the writes on main before that rule are held by the ratchet
// in on-behalf-ratchet.ts. Pure, so the rules are tested without a worker on disk; check-worker.ts
// reads the workers.
import type { Callers, OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { approvedByProblems } from "./approved-by.ts";
import { codeOnly, escape, QUALIFIED } from "./code-text.ts";
import { beforeApproval, handlersOf } from "./handler-source.ts";
import { ACTING } from "./reaches-out.ts";
import { refusingProblems } from "./refusing-rule.ts";
import { toThePerson } from "./to-the-person.ts";

/** A function as this rule reads it: its export name in `src/contracts.ts` and its contract. */
export interface ActsFor {
  /** The name `src/contracts.ts` exports it under. */
  readonly name: string;
  readonly id: string;
  readonly onBehalf: OnBehalf | undefined;
  /** Why it cannot act yet, for a spend or send whose route is not built (`refuses`). */
  readonly refuses: string | undefined;
  /** It changes nothing (`readOnly: true`), so it needs no mark. */
  readonly readOnly: boolean;
  /** A read that says `byNameOnly`: it changes nothing, and no mark opens it to agents. */
  readonly byNameOnly?: boolean;
  /**
   * An event (`private`): only its own worker may call it. The one exemption from saying whom a
   * write acts for; `internal` and `visibility` hide a function from listings, they control no
   * access.
   */
  readonly event: boolean;
  /** Whether it names a describe function (`approvalDescribe`). */
  readonly describes: boolean;
  /** Its failures' JSON Schema, as text: where a failure's tag shows. */
  readonly errors: string;
  /** The hub function that asks the person for it, for a backend only its hub calls (`approvedBy`). */
  readonly approvedBy: string | undefined;
  /** Who calls a deletion or a send no agent can call, which then asks nobody (`calledBy`). */
  readonly calledBy: string | undefined;
  /** Who may call it, as `serve` holds it (`callers`). */
  readonly callers: Callers | undefined;
  /** Why nothing is lost for good, for a write that sounds like a deletion (`keeps`). */
  readonly keeps: string | undefined;
}

/**
 * What the rules read beyond one worker's source: the hub a backend names (`approvedBy`), as
 * check-worker.ts finds it in the repository; whether the worker's iii-permissions.yaml offers a
 * function to agents, and whether agents are kept from it (agent-guard's default deny list and a
 * deny of the worker's own); and the marks of the contracts its source imports, by the name it
 * calls them under (`notesSend`, or `notes.send` for a namespace import).
 */
export interface Context {
  readonly hub: (
    id: string
  ) => { readonly fn: ActsFor; readonly source: string } | undefined;
  readonly exposed: (id: string) => boolean;
  readonly barred: (id: string) => boolean;
  readonly callees: ReadonlyMap<string, OnBehalf | undefined>;
}

/** Nothing known beyond the source: no hub is found and every function is offered to agents. */
const NO_HUBS = new Map<string, { fn: ActsFor; source: string }>();
const UNKNOWN: Context = {
  barred: () => false,
  callees: new Map(),
  exposed: () => true,
  hub: (id) => NO_HUBS.get(id),
};

/** Whether `source` calls `fn(name…` or `fn(name.id…`, across line breaks. */
const calls = (source: string, fns: readonly string[], name: string) =>
  new RegExp(
    `\\b(?:${fns.join("|")})\\(\\s*${QUALIFIED}${escape(name)}(?:\\.id)?\\b`,
    "u"
  ).test(source);

const APPROVAL = ["requirePersonApproval", "spend"];

/** The marks that run only on a person's approval of exactly the call. */
const ASKS = new Set<OnBehalf | undefined>([
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
]);

/**
 * The marks that keep `NeedsPersonApproval` among their failures and a describe line: those that
 * ask, and `administers`, which refuses for now and keeps them for the gate to show later.
 */
const KEEPS_APPROVAL = new Set<OnBehalf | undefined>([...ASKS, "administers"]);

/**
 * The marks that take a write off the baseline without a declared exit: it says it sends, spends,
 * acts or deletes for good.
 */
export const SAYS_IT_ACTS = new Set<OnBehalf | undefined>([
  ...KEEPS_APPROVAL,
  "sends_to_person",
]);

/** A failure and a describe line, which a function that asks, or administers, keeps. */
const keptProblems = (fn: ActsFor): string[] => [
  ...(fn.errors.includes("NeedsPersonApproval")
    ? []
    : [
        `${fn.id} is marked onBehalf: "${fn.onBehalf}", but NeedsPersonApproval is not among its failures. Fix: add NeedsPersonApproval from person-approval/contract to its error`,
      ]),
  ...(fn.describes
    ? []
    : [
        `${fn.id} is marked onBehalf: "${fn.onBehalf}", but names no describe function, so the person reads raw arguments. Fix: approvalDescribe: describeId(${fn.name}), with describeContract and implementDescription saying what, which account and how much (person-approval)`,
      ]),
];

/**
 * A write no single approval bounds refuses, for now, and never asks: an approval it asked for
 * would be refused anyway (`administers_not_for_agents`).
 */
const administersProblems = (
  fn: ActsFor,
  source: string,
  approves: boolean
): string[] => [
  ...(fn.refuses === undefined
    ? [
        `${fn.id} is marked onBehalf: "administers", which always refuses for now, but says no refuses. Fix: refuses: "<why no single approval bounds it>" in its contract, served by \`implement(${fn.name}, refusing(${fn.name}, (input) => new <Refusal>({ … })))\` (person-approval)`,
      ]
    : refusingProblems(fn, source, approves)),
  ...(approves
    ? [
        `${fn.id} is marked onBehalf: "administers" and asks for a person's approval, which an administering write never gets through an agent. Fix: drop the approval call; serve it with refusing(${fn.name}, …)`,
      ]
    : []),
  ...keptProblems(fn),
];

/**
 * A spend, send, physical act or deletion for good asks first: in every handler
 * `implement(<name>, …)` defines, the approval (`requirePersonApproval(<name>)` or a quote store's
 * `spend(<name>, …)`) comes before anything that reaches anyone. Before it, a handler may only take
 * and write the wide-event logger, log through Effect, bind consts from the input and decode the
 * input (`beforeApproval`). It reads the handler's own text, so what a helper does out of sight is
 * not seen.
 */
const approvalProblems = (fn: ActsFor, source: string): string[] => {
  if (fn.refuses !== undefined) {
    return [];
  }
  const handlers = handlersOf(source, fn.name);
  // The approval call itself: `requirePersonApproval(<name>` or `<store>.spend(<name>`.
  const asks = new RegExp(
    `^(?:[\\w$]+\\.)*(?:${APPROVAL.join("|")})\\(\\s*${QUALIFIED}${escape(fn.name)}(?:\\.id)?\\b`,
    "u"
  );
  if (handlers.length === 0) {
    return [
      `${fn.id} is marked onBehalf: "${fn.onBehalf}", but no handler implement(${fn.name}, …) is in its source. Fix: serve it with implement(${fn.name}, …) starting with \`yield* requirePersonApproval(${fn.name})\` (person-approval)`,
    ];
  }
  return handlers.flatMap((handler) => {
    const wrong = beforeApproval(handler, asks, codeOnly(source));
    if (wrong === undefined) {
      return [];
    }
    const acted =
      wrong.kind === "acts"
        ? ACTING.find(([, pattern]) => pattern.test(wrong.text))
        : undefined;
    let what = "it never asks";
    if (wrong.kind === "swallows") {
      what = `it follows the approval with \`${wrong.text}\`, which can let a refused call go on; only .pipe(Effect.tap…(…)) may follow it, and a tap on the refusal (tapError, tapCause, …) may only log it`;
    } else if (wrong.kind === "acts") {
      what =
        acted === undefined
          ? `it does \`${wrong.text}\` first`
          : `it reaches out (${acted[0]}) first: \`${wrong.text}\``;
    }
    return [
      `${fn.id} is marked onBehalf: "${fn.onBehalf}", but its handler (implement(${fn.name}, …)) does not ask for the person's approval first; ${what}. Before the approval a handler may only take and write the wide-event logger, log through Effect, bind consts from the input, decode the input and check it with a function of the worker's whose every return and branch is exactly Effect.void or Effect.fail(new …), and nothing but .pipe(Effect.tap…(…)) may follow the approval call in its statement, a tap on the refusal only logging it. Fix: make \`yield* requirePersonApproval(${fn.name})\` (or a quote store's spend(${fn.name}, …)) come before anything else (person-approval); while its route is not built and it answers a refusal first, say why in its contract with refuses: "…" instead`,
    ];
  });
};

/**
 * A deletion no agent can call (`calledBy`) asks nobody, so what keeps agents from it is checked:
 * `serve` refuses them (`callers: "app"`), or agent-guard does on the engine. A send reaches others, so
 * for one only the first counts, and agent-guard's deny list beside it.
 */
const calledByProblems = (
  fn: ActsFor,
  source: string,
  approves: boolean,
  context: Context
): string[] => [
  ...(approves
    ? [
        `${fn.id} says calledBy, that no agent calls it, and asks for a person's approval, which only an agent's call can carry, so every call of it is refused. Fix: drop calledBy where an agent may ask for it, or drop the approval`,
      ]
    : []),
  ...(fn.onBehalf === "sends" &&
  !(fn.callers === "app" && context.barred(fn.id))
    ? [
        `${fn.id} is marked onBehalf: "sends" and says calledBy, so it reaches others and asks nobody. Fix: callers: "app", for a person's click on the worker's own page, and "${fn.id}" in agent-guard's default deny list (workers/agent-guard/src/default-deny.json) and "!${fn.id}" in iii-permissions.yaml above every rule that would match it; or drop calledBy and ask the person (person-approval)`,
      ]
    : []),
  ...(fn.onBehalf === "sends" || fn.callers === "app" || context.barred(fn.id)
    ? []
    : [
        `${fn.id} says calledBy, that no agent calls it, but nothing keeps agents from it. Fix: callers: "app" when only the worker and its console page call it; else "${fn.id}" in DEFAULT_DENY (workers/agent-guard/src/settings.ts) and "!${fn.id}" in iii-permissions.yaml above every rule that would match it, each with a comment saying why; or drop calledBy and ask the person (person-approval)`,
      ]),
  ...refusingProblems(fn, source, approves),
];

/** A backend write only its hub calls, judged with the hub `approvedBy` names. */
const backendProblems = (
  fn: ActsFor & { readonly approvedBy: string },
  source: string,
  context: Context
) => {
  const hub = context.hub(fn.approvedBy);
  return approvedByProblems(
    fn,
    source,
    hub === undefined
      ? undefined
      : {
          ...hub.fn,
          // The hub is held to its own rules; one approvedBy in turn is reported for that instead.
          problems:
            hub.fn.approvedBy === undefined
              ? onBehalfProblems([hub.fn], hub.source)
              : [],
        },
    context.exposed(fn.id)
  );
};

/**
 * The problems of the functions of one worker, given all of its source but the contracts, and
 * what `context` knows beyond it.
 */
export const onBehalfProblems = (
  functions: readonly ActsFor[],
  source: string,
  context: Context = UNKNOWN
): string[] =>
  functions.flatMap((fn): string[] => {
    const approves = calls(codeOnly(source), APPROVAL, fn.name);
    const { approvedBy } = fn;
    if (approvedBy !== undefined) {
      return ASKS.has(fn.onBehalf)
        ? backendProblems({ ...fn, approvedBy }, source, context)
        : [
            `${fn.id} is approvedBy ${approvedBy}, but is marked ${JSON.stringify(fn.onBehalf)}; only a send, spend, physical act or deletion for good is approved at a hub. Fix: drop approvedBy`,
          ];
    }
    if (fn.calledBy !== undefined) {
      return calledByProblems(fn, source, approves, context);
    }
    if (ASKS.has(fn.onBehalf)) {
      return [
        ...approvalProblems(fn, source),
        ...refusingProblems(fn, source, approves),
        ...keptProblems(fn),
      ];
    }
    if (fn.onBehalf === "administers") {
      return administersProblems(fn, source, approves);
    }
    // Any other write that cannot act yet only refuses, as a spend that cannot does.
    if (fn.refuses !== undefined) {
      return [
        ...refusingProblems(fn, source, approves),
        ...(approves
          ? [
              `${fn.id} asks for a person's approval but is not marked "spends", "sends", "acts_physically" or "deletes_for_good". Fix: that mark in its contract`,
            ]
          : []),
      ];
    }
    if (fn.onBehalf === "sends_to_person") {
      const handlers = handlersOf(source, fn.name);
      return handlers.length > 0 &&
        handlers.every((handler) => toThePerson(handler, context.callees))
        ? []
        : [
            `${fn.id} is marked onBehalf: "sends_to_person", but a handler (implement(${fn.name}, …)) takes its recipient from none of thePerson, theOwnChat or a call of a function marked "sends_to_person". Fix: send to \`(yield* thePerson({ service })).id\` or \`yield* theOwnChat(…)\`, or call notify::send's contract (\`call(<imported contract>, …)\`), never to a recipient from its arguments (person-approval)`,
          ];
    }
    return approves
      ? [
          `${fn.id} asks for a person's approval but is not marked "spends", "sends", "acts_physically" or "deletes_for_good". Fix: that mark in its contract`,
        ]
      : [];
  });

/** The ids of the functions an agent can reach that change something and say nothing of whom for. */
export const unmarkedWrites = (functions: readonly ActsFor[]): string[] =>
  functions
    .flatMap((fn) =>
      fn.onBehalf === undefined &&
      !fn.readOnly &&
      fn.byNameOnly !== true &&
      !fn.event
        ? [fn.id]
        : []
    )
    .toSorted();

/** One source file of a worker, as its path and text. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}
