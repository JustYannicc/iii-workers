// What the guard answers for one call, from what it knows: pure, so every rule is tested without
// an engine. In mode `list` a call is denied only when a glob on the list matches it. In mode
// `default_deny` a call goes on only when something trustworthy says the function may be used by
// an agent: the person's own choice, the definition's reviewed reads and asks, or the mark of a
// worker this deployment reviewed. A function nobody classified is denied the moment it registers.
import { firstMatch } from "./globs.ts";

/** What a person (or the definition, for reviewed stock functions) decided for a function. */
export type Class = "reads" | "asks" | "never";

/** What a function's registration says of itself: trusted only for a reviewed worker. */
export interface Marks {
  readonly readOnly: boolean;
  readonly onBehalf: string | undefined;
  /**
   * It says who calls it, and that no agent does (`called_by`), so it asks no person's approval
   * itself: the one mark believed of any worker, since it only refuses.
   */
  readonly calledBy: boolean;
}

/** One registered function, as the engine lists it, with its worker's version when it has one. */
export interface Registered {
  readonly function_id: string;
  readonly namespace: string;
  readonly worker: string;
  readonly version: string | undefined;
  readonly description: string;
  readonly marks: Marks;
}

/**
 * A person's choice, bound to the worker and version it was made for: a worker replaced by
 * another version, or by another worker of the same name, offers its functions unclassified again.
 */
export interface Choice {
  readonly cls: Class;
  readonly worker: string;
  readonly version: string | undefined;
}

/** The version of a worker connected twice on different versions: no choice binds to it or holds for it. */
export const SEVERAL_VERSIONS = "(several versions)";

/**
 * The guard's own writes: the person's choice of what agents may call, and the guard's reading of
 * the engine's functions. Refused to agents in every mode whatever the settings say, since a
 * deny list stored before they existed does not name them.
 */
export const OWN_WRITES: readonly string[] = [
  "agent-guard::classify",
  "agent-guard::registry::refresh",
];

/** `worker@version`, or the worker alone when it reports no version. */
export const releaseOf = (fn: {
  readonly worker: string;
  readonly version: string | undefined;
}): string =>
  fn.version === undefined ? fn.worker : `${fn.worker}@${fn.version}`;

/** The engine's functions, by namespace and id. */
export type Registry = ReadonlyMap<string, Registered>;

export const keyOf = (namespace: string, functionId: string): string =>
  `${namespace}/${functionId}`;

export interface Known {
  readonly mode: "list" | "default_deny";
  readonly deny: readonly string[];
  /**
   * Workers whose marks this deployment reviewed (ours, built where `check:worker` holds them), as
   * `name` or `name@version`; with a version, only that version is trusted.
   */
  readonly reviewedWorkers: readonly string[];
  /** The definition's reviewed classes, by exact id or `namespace/id`. */
  readonly reads: readonly string[];
  readonly asks: readonly string[];
  /** The person's choices, by `namespace/id`. They win over the definition's while they hold. */
  readonly classes: ReadonlyMap<string, Choice>;
  /** The engine's functions; undefined until the guard has read them. */
  readonly registry: Registry | undefined;
}

export interface Call {
  readonly functionId: string;
  readonly namespace: string | undefined;
}

/** Why a call went on or was refused, for the wide event and the page. */
export type Basis =
  | "list"
  | "starting"
  | "not_registered"
  | "person"
  | "definition"
  | "called_by"
  | "reviewed_mark"
  | "reviewed_unmarked"
  | "unclassified";

export type Verdict =
  | {
      readonly decision: "continue";
      readonly basis: Basis;
      readonly asks: boolean;
      /**
       * False only for what the person or a reviewed worker's mark calls a read, or `reads` one of any
       * other worker.
       */
      readonly changes: boolean;
    }
  | {
      readonly decision: "deny";
      readonly basis: Basis;
      readonly matched?: string;
      readonly worker?: string;
    };

/** Marks of a reviewed worker that let an agent call the function (the gate holds the last four). */
const MARKS_FOR_AGENTS: ReadonlySet<string | undefined> = new Set([
  "nobody_else",
  "sends_to_person",
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
]);
const HELD_BY_GATE: ReadonlySet<string | undefined> = new Set([
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
]);

const named = (list: readonly string[], fn: Registered): boolean =>
  list.includes(fn.function_id) ||
  list.includes(keyOf(fn.namespace, fn.function_id));

/**
 * The class the person or the definition gave a function, the person's first. A person's choice
 * made for another worker or version of it no longer holds.
 */
export const classOf = (
  known: Known,
  fn: Registered
):
  | {
      readonly cls: Class;
      readonly basis: "person" | "definition";
    }
  | undefined => {
  const own = known.classes.get(keyOf(fn.namespace, fn.function_id));
  if (
    own !== undefined &&
    own.version !== SEVERAL_VERSIONS &&
    fn.version !== SEVERAL_VERSIONS &&
    releaseOf(own) === releaseOf(fn)
  ) {
    return { basis: "person", cls: own.cls };
  }
  if (named(known.asks, fn)) {
    return { basis: "definition", cls: "asks" };
  }
  if (named(known.reads, fn)) {
    return { basis: "definition", cls: "reads" };
  }
  return undefined;
};

const isReviewed = (known: Known, fn: Registered): boolean =>
  known.reviewedWorkers.includes(fn.worker) ||
  known.reviewedWorkers.includes(releaseOf(fn));

/**
 * Whether a function that `reads` names changes something all the same. The list also opens changes
 * that need no question, and a reviewed worker's own mark tells them apart: what it doesn't mark
 * read-only is a change, whichever version `reviewedWorkers` names, so an update loosens nothing. Of
 * any other worker, and where the person said it, the word read holds.
 */
const isListedChange = (
  known: Known,
  fn: Registered,
  basis: "person" | "definition"
): boolean =>
  basis === "definition" &&
  !fn.marks.readOnly &&
  known.reviewedWorkers.some(
    (entry) => entry === fn.worker || entry.startsWith(`${fn.worker}@`)
  );

/** What a registered function's own registration lets through, in mode `default_deny`. */
export const decideRegistered = (known: Known, fn: Registered): Verdict => {
  // Before anyone's choice: the worker asks no approval of its own, so a yes given anywhere else, to
  // the gate or by the person's class for it, would run it for an agent.
  if (fn.marks.calledBy) {
    return { basis: "called_by", decision: "deny", worker: fn.worker };
  }
  const classified = classOf(known, fn);
  if (classified !== undefined) {
    return classified.cls === "never"
      ? { basis: classified.basis, decision: "deny", worker: fn.worker }
      : {
          asks: classified.cls === "asks",
          basis: classified.basis,
          changes:
            classified.cls !== "reads" ||
            isListedChange(known, fn, classified.basis),
          decision: "continue",
        };
  }
  if (isReviewed(known, fn)) {
    const mark = fn.marks.onBehalf;
    if (fn.marks.readOnly || MARKS_FOR_AGENTS.has(mark)) {
      return {
        asks: HELD_BY_GATE.has(mark),
        basis: "reviewed_mark",
        changes: !fn.marks.readOnly,
        decision: "continue",
      };
    }
    return { basis: "reviewed_unmarked", decision: "deny", worker: fn.worker };
  }
  return { basis: "unclassified", decision: "deny", worker: fn.worker };
};

export const alwaysDenied = (functionId: string): boolean =>
  OWN_WRITES.includes(functionId) || functionId.endsWith("::failure-detail");

/** What a call may reach: every registration of the id when it names no namespace. */
const candidatesOf = (registry: Registry, call: Call): Registered[] =>
  call.namespace === undefined
    ? [...registry.values()].filter((fn) => fn.function_id === call.functionId)
    : [registry.get(keyOf(call.namespace, call.functionId))].filter(
        (fn): fn is Registered => fn !== undefined
      );

/**
 * The verdict for one call. A call that names no namespace may reach any registration of the id,
 * so it goes on only when every one of them would.
 */
export const decide = (known: Known, call: Call): Verdict => {
  if (alwaysDenied(call.functionId)) {
    return { basis: "list", decision: "deny", matched: call.functionId };
  }
  const matched = firstMatch(known.deny, call.functionId, call.namespace);
  if (matched !== undefined) {
    return { basis: "list", decision: "deny", matched };
  }
  if (known.mode === "list") {
    // The one mark that holds here too, once the engine's functions have been read.
    const own =
      known.registry === undefined
        ? undefined
        : candidatesOf(known.registry, call).find((fn) => fn.marks.calledBy);
    return own === undefined
      ? { asks: false, basis: "list", changes: true, decision: "continue" }
      : { basis: "called_by", decision: "deny", worker: own.worker };
  }
  if (known.registry === undefined) {
    return { basis: "starting", decision: "deny" };
  }
  const candidates = candidatesOf(known.registry, call);
  if (candidates.length === 0) {
    return { basis: "not_registered", decision: "deny" };
  }
  // A call naming no namespace may run in any of them: a deny that holds in one refuses it.
  const listed = candidates
    .map((fn) => firstMatch(known.deny, fn.function_id, fn.namespace))
    .find((glob) => glob !== undefined);
  if (listed !== undefined) {
    return { basis: "list", decision: "deny", matched: listed };
  }
  const verdicts = candidates.map((fn) => decideRegistered(known, fn));
  const refused = verdicts.find((v) => v.decision === "deny");
  if (refused !== undefined) {
    return refused;
  }
  return {
    asks: verdicts.some((v) => v.decision === "continue" && v.asks),
    basis: verdicts[0]?.basis ?? "unclassified",
    changes: verdicts.some((v) => v.decision === "continue" && v.changes),
    decision: "continue",
  };
};
