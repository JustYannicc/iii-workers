// A function's contract: its id, its typed input, output and failure, and the JSON Schemas the
// engine shows for it. Workers that call the function import the same contract.
import * as Schema from "effect/Schema";

import { assertFinite } from "./finite.ts";
import { isRecord } from "./is-record.ts";
import { jsonFormat } from "./json-format.ts";
import { declaredView, declaredVisibility } from "./view-spec.ts";
import type { ViewDeclaration, ViewOptions, Visibility } from "./view-spec.ts";

/** A schema whose values cross the engine as JSON, with no services needed to decode or encode them. */
export type WireSchema<T> = Schema.Top & {
  readonly Type: T;
  readonly DecodingServices: never;
  readonly EncodingServices: never;
};

/** A schema's JSON codec, built once per contract. */
export type JsonCodec<T> = Schema.Codec<T, unknown>;

const jsonCodec = <T>(schema: WireSchema<T>): JsonCodec<T> =>
  Schema.toCodecJson(schema);

/**
 * What a function tells the rules about one call, beside its name, input and caller: whether it
 * reads or writes, and which account it acts for. Only facts the function itself knows.
 */
export const Facts = Schema.Struct({
  account: Schema.optionalKey(
    Schema.String.annotate({
      description: "The account the call acts for, by its name.",
    })
  ),
  effect: Schema.optionalKey(
    Schema.Literals(["read", "write"]).annotate({
      description: "Whether the call only reads, or changes something.",
    })
  ),
});
export type GuardFacts = typeof Facts.Type;

/**
 * How a function meets the guard (`guard()`): the facts it states about each call, or, for a
 * function that must run without asking the rules, the reason in words.
 */
export type GuardDeclaration<I> =
  | {
      /** Facts about this call, from its decoded input. Must not throw. */
      readonly facts: (input: I) => GuardFacts;
      /** What a person can check when the guard refuses before the handler runs. */
      readonly refusalHint?: string;
    }
  | {
      /** Why this function runs without asking the rules. Required, never blank. */
      readonly unguarded: string;
    };

/** A call of an event and what one of its observers asked for, both as they came, not decoded. */
export interface ObservedCall {
  readonly args: unknown;
  readonly input: unknown;
}

/** What an observer of an event may ask for; made with `observerAsks`. */
export interface ObserverArgs {
  readonly schema: Schema.Top;
  readonly wants: (observed: ObservedCall) => boolean;
}

/**
 * The `args` of an event: their schema, and whether an observer that gave them wants a call with this
 * input. What does not decode, an event's own input included, is told rather than kept back.
 */
export const observerAsks = <A, I>(
  schema: Schema.Codec<A, unknown>,
  input: Schema.Codec<I, unknown>,
  wants: (args: A, input: I) => boolean
): ObserverArgs => {
  const argsIn = Schema.decodeUnknownOption(schema);
  const inputIn = Schema.decodeUnknownOption(input);
  return {
    schema,
    wants: (observed) => {
      const asked = argsIn(observed.args);
      const told = inputIn(observed.input);
      return (
        asked._tag === "None" ||
        told._tag === "None" ||
        wants(asked.value, told.value)
      );
    },
  };
};

export interface FunctionSpec<I, O, E> {
  readonly id: string;
  readonly description: string;
  readonly input: WireSchema<I>;
  /** Extra fixed names that input checks can say. See `defineFunction`. */
  readonly inputNames?: (() => Iterable<string>) | undefined;
  readonly output: WireSchema<O>;
  /** The typed failures the handler may return. Callers decode them back into this type. */
  readonly error: WireSchema<E> | undefined;
  /**
   * Only the worker that hosts it may call it; others observe it. For events a worker emits. The
   * engine refuses every other caller: other workers, its page in iii's console, its views (which
   * `mcp-apps` never offers it to), an agent's session and `iii call`.
   */
  readonly private: boolean;
  /** What an observer may ask for, and which calls it then gets. */
  readonly args?: ObserverArgs | undefined;
  /** `false`: nobody may observe it, for a function whose input or output carries a credential. */
  readonly observable?: false | undefined;
  /**
   * Offered to iii's notifications worker under this name. A way never admits observers. `titles: false`:
   * it shows words of its own, whatever it is given.
   */
  readonly notificationWay?:
    | { readonly name: string; readonly titles?: false }
    | undefined;
  /**
   * Facts for the rules, or why the function is not guarded: its `guard` declaration as kept.
   * Absent on a contract built without `defineFunction`: guarded, no facts.
   */
  readonly guarding?: GuardSpec<I>;
  /** The JSON codecs of the three schemas; the package's own business. */
  readonly json: {
    readonly input: JsonCodec<I>;
    readonly output: JsonCodec<O>;
    readonly error: JsonCodec<E> | undefined;
  };
  /** What a person calls it, shown instead of the description. See `defineFunction`. */
  readonly title?: string | undefined;
  /** The view an MCP host shows with this function's result (see README, Views). */
  readonly view?: ViewOptions | undefined;
  /**
   * Who sees it in an app with views; `["model", "app"]` when absent. A listing hint for MCP
   * hosts, not a refusal: any worker can still call it. `callers` refuses.
   */
  readonly visibility?: readonly Visibility[] | undefined;
  /** Who may call it: see `Callers`. Absent: any worker, as with `"any"`. */
  readonly callers?: Callers | undefined;
  /** Whether it acts on who calls it: see `CallerBound`, and `isCallerBound` for the answer. */
  readonly callerBound?: CallerBound | undefined;
  /** Its handler answers a call whose caller the engine does not name. See `defineFunction`. */
  readonly answersUnnamed?: true | undefined;
  /** It changes nothing: a view may call it, and MCP hosts may call it without asking. */
  readonly readOnly?: boolean | undefined;
  /**
   * The id of a function approval-gate may call, with `{ arguments }`, for one line describing
   * what this call would do (`{ summary }`), shown with a held call. See `person-approval`.
   */
  readonly approvalDescribe?: string | undefined;
  /** What it does in a person's name; see `OnBehalf` and `person-approval`. */
  readonly onBehalf?: OnBehalf | undefined;
  /**
   * Why nothing is lost for good, for a `"nobody_else"` write whose name sounds as if something
   * were (`…::remove`, `…::clear`). See `defineFunction`.
   */
  readonly keeps?: string | undefined;
  /**
   * Who calls this `"deletes_for_good"` write, and why that is not an agent: it asks for no
   * approval. See `defineFunction`.
   */
  readonly calledBy?: string | undefined;
  /**
   * Why a write cannot act yet, beside the `onBehalf` mark of what it would be (any of the seven,
   * never `readOnly`): it answers its refusal before anything else, asking no one. Removing it
   * makes what the mark requires (`requirePersonApproval`, `thePerson`) required again; an
   * `administers` write always says it.
   */
  readonly refuses?: string | undefined;
  /**
   * The hub function that asks the person for this write: a backend's send, spend, act or deletion,
   * called only by its hub after the person's approval there. See `defineFunction`.
   */
  readonly approvedBy?: string | undefined;
  /** Why an agent may run this read only where a deployment names it. See `defineFunction`. */
  readonly byNameOnly?: string | undefined;
  /** Plumbing nobody looks up: the engine's default listings leave it out (`metadata: { internal: true }`). */
  readonly internal?: boolean | undefined;
  /** Its answer carries a credential: who it is for, never an agent. See `defineFunction`. */
  readonly returnsCredential?: string | undefined;
  /** Which keys the key guard checks: `"read"`, only those its schemas read. See `defineFunction`. */
  readonly keyGuard?: "read" | "caller" | undefined;
  /** It opens an item that belongs on the chat that asked. See `defineFunction`. */
  readonly createsLinkedItem?: true | undefined;
  /** The flow this function reads, as data (`iii-effect-flow/picture`). See `defineFunction`. */
  readonly flow?: Schema.Json | undefined;
}

/**
 * What a function does in a person's name, for `person-approval` and `pnpm check:worker`:
 * `spends` their money, `sends` something to someone else as them, `acts_physically` in the
 * world (a lock, a heater, a garage door), `deletes_for_good`: it reaches nobody else, but the
 * person cannot get back what it takes (no bin, archive or version history gives it back whole;
 * also when it cannot tell), or it swaps a whole collection for another, which always asks, also
 * where the service keeps the old one for a while; `sends_to_person`, to the person themselves at
 * the account's own address, or `nobody_else`: it changes the person's own things or shared ones in
 * a way that can be taken back, or the worker's own state, costs nothing, reaches nobody and shows
 * nobody anything new. When it cannot tell whom it reaches it is `sends`; when it reaches nobody
 * but cannot tell whether what it takes comes back, `deletes_for_good`. The first four run only on
 * a person's approval of exactly that call (`requirePersonApproval`); `sends_to_person` takes its recipient from the
 * account (`thePerson`), never from an argument. `administers` is a write no single approval
 * bounds: running arbitrary code with an account's rights, replacing a whole system's setup,
 * changing who else may use it. It is never reachable through an agent, and for now it always
 * refuses (`refuses`).
 */
export type OnBehalf =
  | "spends"
  | "sends"
  | "acts_physically"
  | "deletes_for_good"
  | "administers"
  | "sends_to_person"
  | "nobody_else";

const ON_BEHALF: readonly OnBehalf[] = [
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
  "administers",
  "sends_to_person",
  "nobody_else",
];

/** The marks a hub may approve for its backend (`approvedBy`). */
const APPROVED_AT_HUB = new Set<OnBehalf | undefined>([
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
]);

/**
 * Who may call a function. `"app"`: only its app, which is the worker itself and its page in iii's
 * console; `serve` refuses every other caller, and a call the engine names no caller for. Its
 * views are not among them: `mcp-apps` never offers such a function, since every call through
 * that door is an agent's. `"any"`: any worker, said on purpose; a function a view calls says
 * this. `private` is narrower than both: the worker itself only, its page refused too.
 */
export type Callers = "app" | "any";

const CALLERS: ReadonlySet<string> = new Set<Callers>(["app", "any"]);

/**
 * Whether a function acts on who calls it. `true`: it refuses callers by name, keeps its caller's
 * name with what it stores, or answers each caller with its own. Such a function cannot be run by
 * another worker in its caller's place, as approval-gate runs a call from outside iii's chats
 * after a person's yes: it would see the gate. The engine lists it as `caller_bound: true`, and
 * the gate never holds a call of one. `{ no: "why" }`: its handler reads the caller, and a call
 * the gate runs is still as right as any other worker's.
 */
export type CallerBound = true | { readonly no: string };

/**
 * Whether a contract's function acts on who calls it: it says so, only its app may call it
 * (`callers: "app"`), or only its hub may (`approvedBy`).
 */
export const isCallerBound = (spec: {
  readonly approvedBy?: string | undefined;
  readonly callerBound?: CallerBound | undefined;
  readonly callers?: Callers | undefined;
}): boolean =>
  spec.callerBound === true ||
  spec.callers === "app" ||
  spec.approvedBy !== undefined;

/** Throws when what a contract says of its callers contradicts itself. */
const assertCallerBound = (spec: {
  readonly id: string;
  readonly approvedBy?: string | undefined;
  readonly callerBound?: CallerBound | undefined;
  readonly callers?: Callers | undefined;
}) => {
  if (spec.callerBound === undefined || spec.callerBound === true) {
    return;
  }
  if (spec.callerBound.no.trim() === "") {
    throw new Error(
      `${spec.id}: callerBound.no needs why any worker may make its call`
    );
  }
  if (isCallerBound(spec)) {
    throw new Error(
      `${spec.id}: callers "app" and approvedBy let one caller in, so it is caller-bound; drop callerBound.no`
    );
  }
};

/** A contract's `callers`, checked: `"app"` or `"any"`, and never beside `private`. */
const declaredCallers = (
  id: string,
  callers: Callers | undefined,
  isPrivate: boolean | undefined
): Callers | undefined => {
  if (callers === undefined) {
    return undefined;
  }
  if (!CALLERS.has(callers)) {
    throw new Error(`${id}: callers is "app" or "any"`);
  }
  if (isPrivate === true) {
    throw new Error(
      `${id}: a private function is called by its worker only; callers says nothing more`
    );
  }
  return callers;
};

/**
 * The guard declaration as the package keeps it. `facts` is a method so a contract of any input
 * still is an `AnySpec`.
 */
export interface GuardSpec<I> {
  readonly refusalHint?: string;
  readonly unguarded: string | undefined;
  // oxlint-disable-next-line typescript/method-signature-style -- a method's parameter is bivariant, which keeps a contract of any input an `AnySpec`.
  facts(input: I): GuardFacts;
}

const noFacts = (): GuardFacts => ({});

const isGuardSpec = (value: unknown): value is GuardSpec<unknown> =>
  isRecord(value) &&
  typeof value.facts === "function" &&
  (value.unguarded === undefined || typeof value.unguarded === "string");

const guardSpec = <I>(
  id: string,
  declared: GuardDeclaration<I> | undefined,
  kept: unknown
): GuardSpec<I> => {
  if (declared === undefined) {
    // A contract spread into a new one (`{ ...send, id: "mail::send2" }`) keeps its declaration.
    return isGuardSpec(kept) ? kept : { facts: noFacts, unguarded: undefined };
  }
  if ("unguarded" in declared) {
    if (declared.unguarded.trim() === "") {
      throw new Error(
        `${id}: guard.unguarded needs the reason the function runs without asking the rules`
      );
    }
    return { facts: noFacts, unguarded: declared.unguarded };
  }
  return { ...declared, unguarded: undefined };
};

/** A contract of any input, output and failure, for code that only needs its id or formats. */
export type AnySpec = FunctionSpec<unknown, unknown, unknown>;

/** Throws unless `keeps` says something, beside the one mark that promises nothing is lost. */
const assertKeeps = ({
  id,
  keeps,
  onBehalf,
}: {
  readonly id: string;
  readonly keeps?: string | undefined;
  readonly onBehalf?: OnBehalf | undefined;
}) => {
  if (keeps === undefined) {
    return;
  }
  if (onBehalf !== "nobody_else") {
    throw new Error(
      `${id}: keeps is only for a write marked onBehalf "nobody_else", saying why nothing is lost for good`
    );
  }
  if (keeps.trim() === "") {
    throw new Error(`${id}: keeps needs why nothing is lost for good`);
  }
};

/** Throws unless `calledBy` says something, beside the one mark that may go without an approval. */
const assertCalledBy = ({
  approvedBy,
  calledBy,
  id,
  onBehalf,
}: {
  readonly id: string;
  readonly approvedBy?: string | undefined;
  readonly calledBy?: string | undefined;
  readonly onBehalf?: OnBehalf | undefined;
}) => {
  if (calledBy === undefined) {
    return;
  }
  if (onBehalf !== "deletes_for_good") {
    throw new Error(
      `${id}: calledBy is only for a write marked onBehalf "deletes_for_good" that no agent can call`
    );
  }
  if (calledBy.trim() === "") {
    throw new Error(`${id}: calledBy needs who calls it, and why not an agent`);
  }
  if (approvedBy !== undefined) {
    throw new Error(
      `${id}: calledBy says that nobody is asked, approvedBy that its hub asked the person; keep one`
    );
  }
};

/** Throws when a read that runs by name only also carries a mark that opens it, or gives no reason. */
const assertByNameOnly = ({
  byNameOnly,
  id,
  onBehalf,
  private: event,
  readOnly,
}: {
  readonly byNameOnly?: string | undefined;
  readonly id: string;
  readonly onBehalf?: OnBehalf | undefined;
  readonly private?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
}) => {
  if (byNameOnly === undefined) {
    return;
  }
  if (onBehalf !== undefined || readOnly !== undefined || event === true) {
    throw new Error(
      `${id}: byNameOnly is for a read, and stands in place of readOnly: with that or onBehalf it would be open without being named`
    );
  }
  if (byNameOnly.trim() === "") {
    throw new Error(
      `${id}: byNameOnly needs why an agent may not call it everywhere`
    );
  }
};

/** Throws when what a function says it does in a person's name does not hold together. */
const assertMarks = (spec: {
  readonly id: string;
  readonly onBehalf?: OnBehalf | undefined;
  readonly readOnly?: boolean | undefined;
  readonly refuses?: string | undefined;
  readonly keeps?: string | undefined;
  readonly calledBy?: string | undefined;
  readonly approvedBy?: string | undefined;
  readonly returnsCredential?: string | undefined;
  readonly byNameOnly?: string | undefined;
  readonly private?: boolean | undefined;
}) => {
  assertByNameOnly(spec);
  assertKeeps(spec);
  assertCalledBy(spec);
  if (
    spec.returnsCredential !== undefined &&
    spec.returnsCredential.trim() === ""
  ) {
    throw new Error(
      `${spec.id}: returnsCredential needs who the credential is for, and why not an agent`
    );
  }
  if (spec.onBehalf !== undefined && !ON_BEHALF.includes(spec.onBehalf)) {
    throw new Error(`${spec.id}: onBehalf is one of ${ON_BEHALF.join(", ")}`);
  }
  if (spec.refuses !== undefined) {
    if (spec.onBehalf === undefined || spec.readOnly === true) {
      throw new Error(
        `${spec.id}: refuses is only for a write, marked onBehalf as what it would be; never for one that is readOnly or unmarked`
      );
    }
    if (spec.refuses.trim() === "") {
      throw new Error(`${spec.id}: refuses needs the reason it cannot act yet`);
    }
  }
  // No approval of one call bounds what it would do, and a decider's own call cannot yet be told
  // from one an agent released, so it refuses until then.
  if (spec.onBehalf === "administers" && spec.refuses === undefined) {
    throw new Error(
      `${spec.id}: onBehalf "administers" always refuses for now; say why with refuses: "…" and serve it with person-approval's refusing`
    );
  }
  if (spec.approvedBy !== undefined) {
    if (!APPROVED_AT_HUB.has(spec.onBehalf)) {
      throw new Error(
        `${spec.id}: approvedBy is only for a write marked onBehalf "spends", "sends", "acts_physically" or "deletes_for_good", whose hub asks the person`
      );
    }
    if (spec.approvedBy.trim() === "") {
      throw new Error(
        `${spec.id}: approvedBy needs the hub function's full id`
      );
    }
  }
};

const withKeyGuard = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  keyGuard: FunctionSpec<I, O, E>["keyGuard"]
): FunctionSpec<I, O, E> =>
  keyGuard === undefined ? contract : { ...contract, keyGuard };

/** Adds what a contract says of whoever calls it, and of the keys it checks, where it says so. */
const whoCalls = <I, O, E>(
  spec: Pick<
    FunctionSpec<I, O, E>,
    "answersUnnamed" | "callerBound" | "callers" | "id" | "keyGuard"
  >,
  contract: FunctionSpec<I, O, E>
): FunctionSpec<I, O, E> => {
  const bound =
    spec.callerBound === undefined
      ? contract
      : { ...contract, callerBound: spec.callerBound };
  if (spec.answersUnnamed === true) {
    if (spec.callerBound !== true) {
      throw new Error(
        `${spec.id}: answersUnnamed is for a function that acts on who calls it; it needs callerBound: true`
      );
    }
    if (spec.callers === "app") {
      throw new Error(
        `${spec.id}: callers "app" refuses a call without a name before the handler; drop answersUnnamed`
      );
    }
    return withKeyGuard({ ...bound, answersUnnamed: true }, spec.keyGuard);
  }
  return withKeyGuard(bound, spec.keyGuard);
};

/** Only a function that opens an item says so. */
const opensAnItem = ({
  createsLinkedItem,
}: {
  readonly createsLinkedItem?: true | undefined;
}) => (createsLinkedItem === undefined ? {} : { createsLinkedItem });

/**
 * A function's contract. Throws when a schema's JSON form admits non-finite numbers
 * (`Schema.Number`): use `Schema.Finite` or `Schema.Int`.
 */
export const defineFunction = <I, O, E = never>(spec: {
  readonly id: string;
  readonly description: string;
  /**
   * What a person calls it, which the iii app, the registry and MCP hosts show; the description is
   * for agents. 1 to 40 characters on one line, no period at the end, beginning with a verb ("Skip
   * only the next run"); an event's says what happened ("A run ended"). A worker with one of another
   * form does not start.
   */
  readonly title?: string | undefined;
  /**
   * Fixed field names and choices a check knows beyond the schema, from source alone.
   * Never include anything from a call. Read only on invalid input, for the check's words,
   * never for its path or the schema the engine lists.
   */
  readonly inputNames?: (() => Iterable<string>) | undefined;
  readonly input: WireSchema<I>;
  readonly output: WireSchema<O>;
  readonly error?: WireSchema<E> | undefined;
  /**
   * Only the worker that hosts it may call it, for an event it emits: the engine refuses every
   * other caller, its own page and views included.
   */
  readonly private?: boolean;
  /**
   * For an event: what an observer may ask for, such as some places only, and whether one that did
   * wants a call. The engine refuses args that do not fit, and any where an event declares none.
   */
  readonly args?: ObserverArgs | undefined;
  /**
   * `false`: the engine refuses every observer of the function (`NOT_OBSERVABLE`), so no observer
   * receives its input or output. For a function whose payload carries a credential or a secret's
   * value. Needs an engine with `observe.v2`. Absent: observable.
   */
  readonly observable?: false | undefined;
  /**
   * Offered to iii's notifications worker under this name. A way never admits observers. `titles: false`:
   * it shows words of its own, whatever it is given.
   */
  readonly notificationWay?:
    | { readonly name: string; readonly titles?: false }
    | undefined;
  /**
   * Show the result in a view: `views/<name>.html` in the worker's folder, served to MCP hosts as
   * an MCP App. A name, or a name with MCP Apps' resource fields (`csp`, `permissions`,
   * `prefersBorder`, `domain`).
   */
  readonly view?: ViewDeclaration | undefined;
  /**
   * Who sees it in an app with views: `["app"]` for a function only the app's views call, which
   * MCP hosts then hide from the model. `["model", "app"]` when absent. It refuses nobody: any
   * worker, an agent's session and `iii call` still reach it. Pair `["app"]` with `callers`.
   */
  readonly visibility?: readonly Visibility[] | undefined;
  /**
   * Who may call it: `"app"` refuses every caller but the worker and its page in iii's console,
   * and `mcp-apps` never offers it to views; `"any"` says any worker may. See `Callers`.
   */
  readonly callers?: Callers | undefined;
  /**
   * `true` when it acts on who calls it (refuses callers by name, keeps the caller's name, answers
   * each caller with its own): approval-gate then never holds a call of it to run itself.
   * `{ no: "why" }` when its handler reads the caller and that does not matter. Said by itself for
   * `callers: "app"` and `approvedBy`. `pnpm check:worker` asks it of a handler that reads the
   * caller. See `CallerBound`.
   */
  readonly callerBound?: CallerBound | undefined;
  /**
   * With `callerBound`: when the engine does not say who called, the handler starts after the same
   * wait and answers itself, in place of the call failing as `caller_unanswered`. For a caller that
   * is not built on this package and takes every failure for a call that may have done something.
   * The handler reads `knownCaller`, which then answers at once, and does nothing for `unanswered`.
   * Not beside `callers: "app"`. With `guard()` the call still fails: the rules need a name.
   */
  readonly answersUnnamed?: true | undefined;
  /** It changes nothing. The app's views may call it; a view may call nothing else but `["app"]` functions. */
  readonly readOnly?: boolean | undefined;
  /**
   * The id of a function approval-gate may call, with `{ arguments }`, for one line describing
   * what this call would do (`{ summary }`), shown with a held call. See `person-approval`.
   */
  readonly approvalDescribe?: string | undefined;
  /**
   * What it does in a person's name: `spends` money, `sends` to someone else, `acts_physically`,
   * `deletes_for_good` (the person cannot get back what it takes, also when it cannot tell, or it
   * swaps a whole collection),
   * `administers` (what no single approval bounds; never through an agent, refuses for now),
   * `sends_to_person`, or `nobody_else` (it changes only the person's own things or the worker's own
   * state, and nothing the person cannot get back, or something shared in a way that can be taken
   * back, costs nothing, reaches nobody and shows nobody anything new). When it cannot tell whom it
   * reaches it `sends`; when it cannot tell whether what it takes comes back, `deletes_for_good`. See `OnBehalf`; `pnpm check:worker`
   * holds the handler to it.
   */
  readonly onBehalf?: OnBehalf | undefined;
  /**
   * For a `"nobody_else"` write that deletes, removes or replaces by its name: in one sentence, why
   * nothing is lost for good ("it stays in the library", "the service gives it back for 30 days").
   * `pnpm check:worker` asks for it; a write that has no such sentence, or that swaps a whole
   * collection, is `"deletes_for_good"`.
   */
  readonly keeps?: string | undefined;
  /**
   * For a `"deletes_for_good"` write no agent can call: who calls it, and why that is not an agent
   * (the person, by a button on the worker's page; connect, once the person removed the account).
   * It then asks for no approval, which only an agent's call can carry. Nothing in the function
   * refuses an agent for it: `callers: "app"` does, or agent-guard on the engine, and
   * `pnpm check:worker` holds it to one of the two.
   */
  readonly calledBy?: string | undefined;
  /**
   * For a write whose route is not built yet: why it cannot act, in a few words. It keeps the
   * `onBehalf` mark of what it would be, any of the seven (never `readOnly`), and its handler
   * is person-approval's `refusing`, which answers the refusal and does nothing else; one marked
   * `"spends"`, `"sends"`, `"acts_physically"`, `"deletes_for_good"` or `"administers"` keeps its
   * `NeedsPersonApproval` failure and describe line, and calls no `requirePersonApproval`. Required
   * with `"administers"`.
   */
  readonly refuses?: string | undefined;
  /**
   * For a backend's `"spends"`, `"sends"`, `"acts_physically"` or `"deletes_for_good"` write that
   * only its hub calls: the full id of the hub function, marked the same, that asks for the
   * person's approval. The handler refuses every caller but the hub's worker first, and asks no one
   * itself.
   */
  readonly approvedBy?: string | undefined;
  /**
   * In place of `readOnly`, for a read an agent may not make everywhere, such as one that shows a
   * person's pictures: why not, in a few words. The engine is told of no mark that opens it, so
   * agent-guard refuses it in mode `default_deny` until the deployment names it (`reads`, `asks`,
   * `personChats` or `personTurns`). A list somebody forgot leaves it closed. Only agents are held
   * to it: any worker may call it, as any other function.
   */
  readonly byNameOnly?: string | undefined;
  /**
   * Plumbing: the target of an observer or a route, or a hook such as `<worker>::on-config-change`.
   * The engine's default listings (`engine::functions::list`) leave it out, as iii's own workers
   * mark theirs; it can still be called.
   */
  readonly internal?: boolean | undefined;
  /**
   * Its answer carries a credential (a token, a key, a code that signs someone in, a link that
   * opens without signing in): who it is for, and why not an agent, in a few words. No agent may
   * call it: `pnpm check:worker` holds it to agent-guard's default deny list and to a `!` rule in
   * the worker's iii-permissions.yaml, and the worker keeps payloads off traces.
   */
  readonly returnsCredential?: string | undefined;
  /**
   * Which keys iii-effect's key guard checks, on a runtime that fails its self-test. Absent: every
   * key of the payload or result. `"read"`: only the keys its schemas read (the schema's own
   * encoding of what it decoded). It holds only for an answer the engine itself builds, whose
   * named fields it never escapes: a sender that escapes a plain name can make an optional field
   * vanish unseen, so `pnpm check:worker` allows it only for the callees listed in
   * `scripts/key-guard-modes.json`. `"caller"`: none; the caller checks each item it keeps with
   * `unreadableKeyIn` and skips one that fails, for a list read whole (the engine's log records);
   * listed there too.
   */
  readonly keyGuard?: "read" | "caller" | undefined;
  /**
   * It opens one pull request, merge request, issue or ticket and answers its address: iii's harness
   * links what it opened to the chat that asked (`metadata: { linked_items: { creates: true } }`).
   */
  readonly createsLinkedItem?: true | undefined;
  /**
   * The declaration of the flow this function reads, on `<flow>::get` alone, where
   * iii-effect-flow puts it: it goes on the function's metadata as `flow`, so a listing of the
   * engine's functions shows which worker serves a flow, and its stages, without a call.
   */
  readonly flow?: Schema.Json | undefined;
  /** How the function meets the guard; see `GuardDeclaration`. Absent: guarded, no facts. */
  readonly guard?: GuardDeclaration<NoInfer<I>>;
  /** The kept declaration of a contract spread into this one; `guard` replaces it. */
  readonly guarding?: unknown;
}): FunctionSpec<I, O, E> => {
  const { internal } = spec;
  if (internal === true && spec.view !== undefined) {
    // door offers no internal function, so its view would never be shown.
    throw new Error(`${spec.id}: an internal function cannot have a view`);
  }
  assertMarks(spec);
  assertCallerBound(spec);
  assertFinite(`${spec.id} input`, spec.input);
  assertFinite(`${spec.id} output`, spec.output);
  if (spec.error !== undefined) {
    assertFinite(`${spec.id} error`, spec.error);
  }
  const contract: FunctionSpec<I, O, E> = {
    description: spec.description,
    error: spec.error,
    guarding: guardSpec(spec.id, spec.guard, spec.guarding),
    id: spec.id,
    input: spec.input,
    inputNames: spec.inputNames,
    json: {
      error: spec.error === undefined ? undefined : jsonCodec(spec.error),
      input: jsonCodec(spec.input),
      output: jsonCodec(spec.output),
    },
    output: spec.output,
    private: spec.private ?? false,
    ...(spec.notificationWay === undefined
      ? { observable: spec.observable }
      : { notificationWay: spec.notificationWay, observable: false as const }),
    args: spec.args,
    ...(spec.view === undefined
      ? {}
      : { view: declaredView(spec.id, spec.view) }),
    ...(spec.visibility === undefined
      ? {}
      : { visibility: declaredVisibility(spec.id, spec.visibility) }),
    ...(spec.readOnly === undefined ? {} : { readOnly: spec.readOnly }),
    callers: declaredCallers(spec.id, spec.callers, spec.private),
    title: spec.title,
    ...(spec.approvalDescribe === undefined
      ? {}
      : { approvalDescribe: spec.approvalDescribe }),
    ...(spec.onBehalf === undefined ? {} : { onBehalf: spec.onBehalf }),
    ...(internal === true ? { internal } : {}),
  };
  // Only a flow's own `get` carries the flow's declaration.
  const flowing =
    spec.flow === undefined ? contract : { ...contract, flow: spec.flow };
  // Only a function whose answer carries a credential says who it is for.
  const credential =
    spec.returnsCredential === undefined
      ? flowing
      : { ...flowing, returnsCredential: spec.returnsCredential };
  // Only a backend's write carries its hub, and only a write that cannot act yet carries why.
  const approved =
    spec.approvedBy === undefined
      ? credential
      : { ...credential, approvedBy: spec.approvedBy };
  const refusing =
    spec.refuses === undefined
      ? approved
      : { ...approved, refuses: spec.refuses };
  // Only a write whose name sounds like a deletion says why it is none.
  const kept =
    spec.keeps === undefined ? refusing : { ...refusing, keeps: spec.keeps };
  // Only a deletion no agent can call says who does.
  const called =
    spec.calledBy === undefined ? kept : { ...kept, calledBy: spec.calledBy };
  const named =
    spec.byNameOnly === undefined
      ? called
      : { ...called, byNameOnly: spec.byNameOnly };
  return whoCalls(spec, { ...named, ...opensAnItem(spec) });
};

/** What the engine shows for a function: its description, both formats, and any metadata. */
export const registration = (
  spec: AnySpec,
  metadata?: Record<string, unknown>
) => {
  const shown = {
    description: spec.description,
    request_format: jsonFormat(spec.input),
    response_format: jsonFormat(spec.output),
    ...(spec.private ? { private: true } : {}),
    ...(metadata === undefined ? {} : { metadata }),
  };
  // Only an event whose observers may ask for some of its calls has args.
  const asking =
    spec.args === undefined
      ? shown
      : {
          ...shown,
          args_format: jsonFormat(spec.args.schema),
          wants: spec.args.wants,
        };
  // `observable` only when false: the engine reads its absence as observable.
  return spec.observable === false
    ? { ...asking, observable: false as const }
    : asking;
};
