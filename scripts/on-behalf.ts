import type { Node } from "@babel/types";

// A function that acts in a person's name keeps to `person-approval` (AGENTS.md): one that spends
// or sends to someone else runs only on the person's approval of exactly that call, and one that
// sends to the person themselves takes the recipient from their account. The contract says which
// (`onBehalf`), and the handler's source has to match it. Every function that changes something
// says which, `nobody_else` included; the writes on main before that rule are held by the ratchet
// in on-behalf-ratchet.ts. Pure, so the rules are tested without a worker on disk; check-worker.ts
// reads the workers.
import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { approvedByProblems } from "./approved-by.ts";
import {
  ACTING,
  beforeApproval,
  codeOnly,
  escape,
  handlersOf,
  reachesOut,
} from "./handler-source.ts";
import { handlersOf as treeHandlersOf } from "./source-tree-defs.ts";
import { callsIn, importsOf, nameOf, stringOf, within } from "./source-tree.ts";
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
}

/**
 * What the rules read beyond one worker's source: the hub a backend names (`approvedBy`), as
 * check-worker.ts finds it in the repository; whether the worker's iii-permissions.yaml offers a
 * function to agents; and the marks of the contracts its source imports, by the name it calls them
 * under (`notesSend`, or `notes.send` for a namespace import).
 */
export interface Context {
  readonly hub: (
    id: string
  ) => { readonly fn: ActsFor; readonly source: string } | undefined;
  readonly exposed: (id: string) => boolean;
  readonly callees: ReadonlyMap<string, OnBehalf | undefined>;
}

/** Nothing known beyond the source: no hub is found and every function is offered to agents. */
const NO_HUBS = new Map<string, { fn: ActsFor; source: string }>();
const UNKNOWN: Context = {
  callees: new Map(),
  exposed: () => true,
  hub: (id) => NO_HUBS.get(id),
};

/** A contract read off an import or a factory's result: `c.send` for `send`. */
const QUALIFIED = "(?:[\\w$]+\\.)?";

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
]);

/** The marks that take a write off the baseline without a declared exit: it says it sends, spends or acts. */
export const SAYS_IT_ACTS = new Set<OnBehalf | undefined>([
  ...ASKS,
  "sends_to_person",
]);

/**
 * A spend, send or physical act asks first: in every handler `implement(<name>, …)` defines, the
 * approval (`requirePersonApproval(<name>)` or a quote store's `spend(<name>, …)`) comes before
 * anything that reaches anyone. Before it, a handler may only take and write the wide-event logger,
 * log through Effect, bind consts from the input and decode the input (`beforeApproval`). It reads
 * the handler's own text, so what a helper does out of sight is not seen.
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
      what = `it follows the approval with \`${wrong.text}\`, which can let a refused call go on; only .pipe(Effect.tap…(…)) may follow it`;
    } else if (wrong.kind === "acts") {
      what =
        acted === undefined
          ? `it does \`${wrong.text}\` first`
          : `it reaches out (${acted[0]}) first: \`${wrong.text}\``;
    }
    return [
      `${fn.id} is marked onBehalf: "${fn.onBehalf}", but its handler (implement(${fn.name}, …)) does not ask for the person's approval first; ${what}. Before the approval a handler may only take and write the wide-event logger, log through Effect, bind consts from the input, decode the input and check it with a function of the worker's whose every return and branch is exactly Effect.void or Effect.fail(new …), and nothing but .pipe(Effect.tap…(…)) may follow the approval call in its statement. Fix: make \`yield* requirePersonApproval(${fn.name})\` (or a quote store's spend(${fn.name}, …)) come before anything else (person-approval); while its route is not built and it answers a refusal first, say why in its contract with refuses: "…" instead`,
    ];
  });
};

/**
 * A function that says it refuses only refuses: every handler of it is person-approval's
 * `refusing(<contract>, …)`, what it is given reaches nothing, and nothing asks for the person's
 * approval of it anywhere, which would never run.
 */
const refusingProblems = (
  fn: ActsFor,
  source: string,
  approves: boolean
): string[] => {
  if (fn.refuses === undefined) {
    return [];
  }
  const name = escape(fn.name);
  const served = [
    ...source.matchAll(
      new RegExp(`\\bimplement\\(\\s*${QUALIFIED}${name}\\b`, "gu")
    ),
  ].length;
  const byRefusing = [
    ...source.matchAll(
      new RegExp(
        `\\bimplement\\(\\s*${QUALIFIED}${name}\\s*,\\s*refusing\\(\\s*${QUALIFIED}${name}\\b`,
        "gu"
      )
    ),
  ].length;
  const found = [...new Set(handlersOf(source, fn.name).flatMap(reachesOut))];
  const elsewhere =
    approves &&
    !found.includes("requirePersonApproval(") &&
    !found.includes("spend(")
      ? [`requirePersonApproval(${fn.name}) or spend(${fn.name}, …) elsewhere`]
      : [];
  const all = [...found, ...elsewhere];
  return [
    ...(served > 0 && byRefusing === served
      ? []
      : [
          `${fn.id} says it refuses (${JSON.stringify(fn.refuses)}), but ${served === 0 ? "no handler serves it" : `a handler of it is not refusing(${fn.name}, …)`}. Fix: \`implement(${fn.name}, refusing(${fn.name}, (input) => new <Refusal>({ … })))\` with refusing from person-approval; or drop refuses and ask for the person's approval with \`yield* requirePersonApproval(${fn.name})\``,
        ]),
    ...(all.length === 0
      ? []
      : [
          `${fn.id} says it refuses (${JSON.stringify(fn.refuses)}), but its handler (implement(${fn.name}, …)) reaches out: ${all.join(", ")}. Fix: refuse before anything else, with nothing but the refusal in the handler; or drop refuses and ask for the person's approval with \`yield* requirePersonApproval(${fn.name})\``,
        ]),
  ];
};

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
            `${fn.id} is approvedBy ${approvedBy}, but is marked ${JSON.stringify(fn.onBehalf)}; only a send, spend or physical act is approved at a hub. Fix: drop approvedBy`,
          ];
    }
    if (ASKS.has(fn.onBehalf)) {
      return [
        ...approvalProblems(fn, source),
        ...refusingProblems(fn, source, approves),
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
    }
    // Any other write that cannot act yet only refuses, as a spend that cannot does.
    if (fn.refuses !== undefined) {
      return [
        ...refusingProblems(fn, source, approves),
        ...(approves
          ? [
              `${fn.id} asks for a person's approval but is not marked "spends", "sends" or "acts_physically". Fix: that mark in its contract`,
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
          `${fn.id} asks for a person's approval but is not marked "spends", "sends" or "acts_physically". Fix: that mark in its contract`,
        ]
      : [];
  });

/** The ids of the functions an agent can reach that change something and say nothing of whom for. */
export const unmarkedWrites = (functions: readonly ActsFor[]): string[] =>
  functions
    .flatMap((fn) =>
      fn.onBehalf === undefined && !fn.readOnly && !fn.event ? [fn.id] : []
    )
    .toSorted();

/** One source file of a worker, as its path and text. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The value of a property named `key` in an object literal node, if it has one. */
const propertyOf = (node: Node | undefined, key: string): Node | undefined => {
  if (node?.type !== "ObjectExpression") {
    return undefined;
  }
  const found = node.properties.find(
    (p) =>
      p.type === "ObjectProperty" &&
      (nameOf(p.key) === key || stringOf(p.key) === key)
  );
  return found?.type === "ObjectProperty" ? found.value : undefined;
};

/**
 * That a person approved a site write is held by a type: web-sessions' `approvedWrite` takes the
 * proof person-approval's `requirePersonApproval` returns. What is left for a parser is the other
 * door: in a worker that drives a site through web-sessions, the handler of a function marked
 * onBehalf makes no `json` call that is not a GET (one that binds nothing to what the person
 * approved), and none whose method it cannot read. A call in a helper the handler calls is not
 * within the handler; that is this check's limit.
 */
export const webWriteProblems = (
  functions: readonly ActsFor[],
  files: readonly SourceFile[]
): string[] =>
  files.flatMap(({ path, text }) => {
    const onSite = importsOf(text, path).some(
      (i) => !i.dynamic && i.specifier.startsWith("web-sessions/")
    );
    if (!onSite) {
      return [];
    }
    const marked = treeHandlersOf(text, path).flatMap((handler) => {
      const fn = functions.find((f) => f.name === handler.contract);
      return fn?.onBehalf === undefined ? [] : [{ fn, handler }];
    });
    return callsIn(text, path).flatMap((c) => {
      if (c.callee !== "json") {
        return [];
      }
      const inside = marked.findLast(({ handler }) => within(handler, c));
      if (inside === undefined) {
        return [];
      }
      const method = propertyOf(c.args[0], "method");
      const literal = stringOf(method);
      if (literal !== undefined && !WRITES.has(literal.toUpperCase())) {
        return [];
      }
      return [
        `${path}:${c.line}: ${inside.fn.id} writes to a site with ${literal === undefined ? "a json call whose method it cannot read" : `a ${literal} json call`}, which binds nothing to what the person approved. Fix: a run with a preview and approvedWrite(<its approval>, …); a write that is the person's alone stays in an unmarked function`,
      ];
    });
  });
