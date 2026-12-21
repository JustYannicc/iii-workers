// What the guard's page shows and does: every function as agents meet it, and the person's
// choice for those nobody classified.
import type { Semaphore } from "effect";
import { Effect, Ref } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { setClass } from "./classes.ts";
import type { ClassesRef } from "./classes.ts";
import { classify, functions, GateUnavailable } from "./contracts.ts";
import type { FunctionRow } from "./contracts.ts";
import {
  alwaysDenied,
  classOf,
  decideRegistered,
  keyOf,
  releaseOf,
  SEVERAL_VERSIONS,
} from "./decide.ts";
import type { Known, Registered } from "./decide.ts";
import { gateHolds, holdInGate, PAGE_SESSION } from "./gate.ts";
import { inventoryMatcher } from "./globs.ts";
import { knownNow } from "./guard.ts";
import type { RegistryRef } from "./registry.ts";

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
  const classified = classOf(known, fn);
  if (classified !== undefined) {
    return { decidedBy: classified.basis, standing: classified.cls };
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

type Row = typeof FunctionRow.Type;

/** One function as the page shows it. */
const rowOf = (
  known: Known,
  fn: Registered,
  standing: Standing,
  decidedBy: DecidedBy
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
    // Only an `asks` depends on the gate: the page shows whether it holds it now.
    if (standing === "asks") {
      shown = {
        ...shown,
        gate_holds: yield* gateHolds(
          fn.function_id,
          { implicit: undefined, namespace: fn.namespace },
          PAGE_SESSION
        ),
      };
    }
    // A choice made for another worker or version no longer holds; the page shows it beside.
    const earlier = known.classes.get(keyOf(fn.namespace, fn.function_id));
    if (earlier !== undefined && releaseOf(earlier) !== releaseOf(fn)) {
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
      const rows: Row[] = [];
      const match = inventoryMatcher(known.deny);
      for (const fn of known.registry?.values() ?? []) {
        const { standing, decidedBy } = standingOf(known, fn, match);
        const open = standing === "unclassified";
        if (
          (want === "unclassified" && !open) ||
          (want === "classified" && open)
        ) {
          continue;
        }
        rows.push(yield* rowOf(known, fn, standing, decidedBy));
      }
      rows.sort(
        (a, b) =>
          a.worker.localeCompare(b.worker) ||
          a.function_id.localeCompare(b.function_id)
      );
      log.set({ functions: { only: want, rows: rows.length } });
      return {
        functions: rows,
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
          ? yield* holdInGate(registered.map((fn) => fn.function_id)).pipe(
              Effect.mapError(
                (cause) => new GateUnavailable({ reason: cause.message })
              )
            )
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
        } else if (release.version === SEVERAL_VERSIONS) {
          // Two versions connected at once: which one the person judged is unknown.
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
          now: (yield* Ref.get(classes)).size,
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
