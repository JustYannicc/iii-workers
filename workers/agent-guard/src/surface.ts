// What agent-guard::functions and agent-guard::classify do: every function as agents meet it, and the
// person's choice for those nobody classified.
import type { Semaphore } from "effect";
import { Effect, Ref } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { setClass } from "./classes.ts";
import type { ClassesRef } from "./classes.ts";
import { classify, functions } from "./contracts.ts";
import type { FunctionRow } from "./contracts.ts";
import {
  alwaysDenied,
  classOf,
  decideRegistered,
  decideUnlisted,
  keyOf,
  onlyForPersonChats,
  releaseOf,
  SEVERAL_VERSIONS,
} from "./decide.ts";
import type { Known, Registered } from "./decide.ts";
import {
  gateHolds,
  holdInGate,
  PAGE_SESSION,
  storedFloor,
  surelyHeld,
} from "./gate.ts";
import { inventoryMatcher } from "./globs.ts";
import { knownNow, markRule } from "./guard.ts";
import type { RegistryRef } from "./registry.ts";
import { settings } from "./settings.ts";

type Standing =
  | "denied_by_list"
  | "reads"
  | "asks"
  | "never"
  | "reviewed_mark"
  | "reviewed_unmarked"
  | "unclassified";

type DecidedBy = "list" | "person" | "definition" | "mark" | "nobody";

/** Where a function stands for agents, and who put it there. */
interface Placed {
  readonly standing: Standing;
  readonly decidedBy: DecidedBy;
}

const standingOf = (
  known: Known,
  fn: Registered,
  match: ReturnType<typeof inventoryMatcher>
): Placed => {
  if (
    alwaysDenied(fn.function_id) ||
    match(fn.function_id, fn.namespace) !== undefined
  ) {
    return { decidedBy: "list", standing: "denied_by_list" };
  }
  if (fn.marks.calledBy) {
    return { decidedBy: "mark", standing: "never" };
  }
  const classified = classOf(known, fn);
  if (classified !== undefined) {
    return { decidedBy: classified.basis, standing: classified.cls };
  }
  // Opened by its own list, to a person's chats alone: the row says that beside.
  if (onlyForPersonChats(known, fn)) {
    return { decidedBy: "definition", standing: "reads" };
  }
  const verdict = decideRegistered(known, fn);
  if (verdict.basis === "reviewed_mark") {
    return { decidedBy: "mark", standing: "reviewed_mark" };
  }
  if (verdict.basis === "reviewed_unmarked") {
    return { decidedBy: "mark", standing: "reviewed_unmarked" };
  }
  return { decidedBy: "nobody", standing: "unclassified" };
};

/** Whether a call the guard would let on still needs a read-only mark, by the hook's own rule. */
const needsMark = (
  known: Known,
  fn: Registered,
  { standing }: Placed,
  readOnlyOnly: readonly string[]
): boolean => {
  const verdict = decideUnlisted(known, fn);
  return (
    standing !== "denied_by_list" &&
    verdict.decision === "continue" &&
    markRule(verdict, readOnlyOnly, fn.function_id, fn.namespace) !== undefined
  );
};

type Row = typeof FunctionRow.Type;

/** Where a call that names no namespace goes. */
const IMPLICIT = "default";

/** What the gate says of all functions at once, each read at most once for one list. */
interface Gate {
  readonly floor: typeof storedFloor;
  readonly surely: typeof surelyHeld;
}

/** Whether the gate holds a function that asks: known at once for most, else asked by its probe. */
const heldByGate = (fn: Registered, gate: Gate) =>
  Effect.gen(function* held() {
    const surely = yield* gate.surely;
    return (
      surely(fn.function_id, fn.namespace) ||
      (yield* gateHolds(
        fn.function_id,
        { implicit: IMPLICIT, namespace: fn.namespace },
        PAGE_SESSION,
        gate.floor
      ))
    );
  });

/** One function as agent-guard::functions answers it. */
const rowOf = (
  known: Known,
  fn: Registered,
  { standing, decidedBy }: Placed,
  gate: Gate
) =>
  Effect.gen(function* row() {
    let shown: Row = {
      decided_by: decidedBy,
      description: fn.description,
      function_id: fn.function_id,
      namespace: fn.namespace,
      says_it_reads: fn.marks.readOnly,
      standing,
      worker: fn.worker,
    };
    if (fn.version !== undefined) {
      shown = { ...shown, version: fn.version };
    }
    if (onlyForPersonChats(known, fn)) {
      shown = { ...shown, only_in_persons_chats: true };
    }
    // Only an `asks` depends on the gate: the row says whether it holds it now.
    if (standing === "asks") {
      shown = {
        ...shown,
        gate_holds: yield* heldByGate(fn, gate),
      };
    }
    // A choice made for another worker or version no longer holds; the row says it beside. A
    // `never` still does, and is the row's standing.
    const earlier = known.classes.get(keyOf(fn.namespace, fn.function_id));
    if (
      earlier !== undefined &&
      earlier.cls !== "never" &&
      releaseOf(earlier) !== releaseOf(fn)
    ) {
      const was = { class: earlier.cls, worker: earlier.worker };
      shown = {
        ...shown,
        earlier_choice:
          earlier.version === undefined
            ? was
            : { ...was, version: earlier.version },
      };
    }
    return shown;
  });

export const functionsLive = (registry: RegistryRef, classes: ClassesRef) =>
  implement(functions, ({ only }) =>
    Effect.gen(function* list() {
      const log = yield* EvlogLogger;
      const known = yield* knownNow(registry, classes);
      const want = only ?? "unclassified";
      const match = inventoryMatcher(known.deny);
      const { readOnlyOnly } = yield* settings.get;
      const wanted = [...(known.registry?.values() ?? [])].flatMap((fn) => {
        const placed = standingOf(known, fn, match);
        const open = placed.standing === "unclassified";
        return want === "all" || (want === "unclassified") === open
          ? [{ fn, placed }]
          : [];
      });
      const gate: Gate = {
        floor: yield* Effect.cached(storedFloor),
        surely: yield* Effect.cached(surelyHeld),
      };
      const rows: Row[] = [];
      for (const { fn, placed } of wanted) {
        const row = yield* rowOf(known, fn, placed, gate);
        rows.push(
          needsMark(known, fn, placed, readOnlyOnly)
            ? { ...row, needs_read_only_mark: true }
            : row
        );
      }
      rows.sort(
        (a, b) =>
          a.worker.localeCompare(b.worker) ||
          a.function_id.localeCompare(b.function_id)
      );
      log.set({ functions: { only: want, rows: rows.length } });
      return {
        functions: rows,
        held_servers: [...known.heldServers].toSorted(),
        mode: known.mode,
        registry_loaded: known.registry !== undefined,
      };
    })
  );

export const classifyLive = (
  registry: RegistryRef,
  classes: ClassesRef,
  lock: Semaphore.Semaphore
) =>
  implement(classify, ({ functions: chosen, class: cls }) =>
    Effect.gen(function* choose() {
      const log = yield* EvlogLogger;
      const now = yield* Ref.get(registry);
      const registered = chosen.filter(
        (fn) => now?.has(keyOf(fn.namespace, fn.function_id)) === true
      );
      // `asks` means each call waits for the person: the gate holds it, by exact id. The gate goes
      // first, so a choice the gate cannot carry out is never recorded.
      const held =
        cls === "asks"
          ? yield* holdInGate(registered.map((fn) => fn.function_id))
          : [];
      const missing: string[] = [];
      const unbound: string[] = [];
      for (const fn of chosen) {
        const key = keyOf(fn.namespace, fn.function_id);
        const release = now?.get(key);
        if (cls === "clear") {
          yield* setClass(classes, key, undefined);
        } else if (release === undefined) {
          // A choice binds to the worker and version that registered the function.
          missing.push(key);
        } else if (release.version === SEVERAL_VERSIONS && cls !== "never") {
          // Two versions connected at once: which one the person judged is unknown. A `never` holds
          // for both, so it is kept, with SEVERAL_VERSIONS as its version.
          unbound.push(key);
        } else {
          yield* setClass(classes, key, {
            cls,
            version: release.version,
            worker: release.worker,
          });
        }
      }
      log.set({
        classify: {
          class: cls,
          functions: chosen.length,
          held_by_gate: held.length,
          not_registered: missing.length,
          several_versions: unbound.length,
          now: (yield* Ref.get(classes)).functions.size,
        },
      });
      return {
        classified: chosen.length - missing.length - unbound.length,
        held_by_gate: held,
        not_registered: missing,
        several_versions: unbound,
      };
    }).pipe(
      Effect.catchTag("KeyValueStoreError", Effect.die),
      // Never between a load's read and its write: the load would set an older snapshot.
      lock.withPermits(1)
    )
  );
