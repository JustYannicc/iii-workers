// One reader for everybody: the same question asked by five windows is one request, and when the service
// gives no new answer the last one stands, with its age.
import { Clock, Context, Effect, Semaphore } from "effect";
import { constUndefined } from "effect/Function";
import type { IIIWorker } from "iii-effect";

import { changedAt, deskOf, holdOf } from "./desk.ts";
import type { Desk, Kept } from "./desk.ts";
import type { ItemsFailed, Late } from "./format.ts";
import { problemOf } from "./problems.ts";
import type { Who } from "./problems.ts";

/** Questions of one sort that are kept; the one not asked for longest goes first. */
const MOST = 200;

interface Slot<A> extends Kept {
  answer?: { readonly at: number; readonly value: A };
  failed?: { readonly failure: ItemsFailed; readonly turn: number };
  readonly gate: Semaphore.Semaphore;
  /** Counts who asks here and when the service is asked: a clock can say the same for two in a row. */
  turn: number;
  /** When the service was asked for the answer, in turns. */
  asked: number;
  /** The answer knows of every change until this time, though it was asked for before: it brought it. */
  knows: number;
}

/** An answer on a shelf that another one is made of. */
export type Part = Pick<Slot<unknown>, "answer" | "knows">;
/** Where a read notes the parts it is made of, for whoever wants to know them (open.ts). */
export const Parts = Context.Reference<Set<Part> | undefined>(
  "item-pages/Parts",
  { defaultValue: constUndefined }
);

export interface Got<A> {
  /** When the service was asked for it. */
  readonly at: number;
  readonly late?: Late;
  readonly value: A;
}

export interface Asked {
  /** How old an answer may be, in milliseconds. */
  readonly age: number;
  /** It stays as it is, such as a commit: a change elsewhere does not make it old. */
  readonly isFixed?: boolean;
  /** Ask the service now. */
  readonly fresh?: boolean | undefined;
  /** A list or a look, which stop before the limit is used up. */
  readonly isList?: boolean;
  /**
   * An answer that was asked for before this time is for whoever waited for it and nobody after them: the
   * service may not have known yet what had just changed.
   */
  readonly keepFrom?: number;
}

/** What an older answer may stand in for: never for an account that may no longer see it. */
const PASSES = new Set(["rate_limited", "timeout", "unavailable"]);
/** Whether another try a while later may get an answer. */
export const willPass = ({ code }: Pick<ItemsFailed, "code">) =>
  PASSES.has(code);

export const stamp = (ms: number) => new Date(ms).toISOString();

/** What to say of several who were asked in turn: the failure that may pass, before one who is not shown it. */
export const tellingOf = (failures: readonly ItemsFailed[]) =>
  failures.find(willPass) ?? failures[0];

/** Of several answers the first that is an older one, and why the others are that are too. */
export const stillLate = (answers: readonly Pick<Got<unknown>, "late">[]) => {
  const [late, ...others] = answers.flatMap((each) => each.late ?? []);
  return { late, problems: others.map(({ problem }) => problem) };
};

/** An answer that is kept. */
export interface Known<A> extends Kept {
  readonly at: number;
  readonly value: A;
}

/** A shelf for answers of one shape. */
export const keeping = <A>() => {
  const shelves = new WeakMap<Desk, Map<string, Slot<A>>>();

  const slotOf = (desk: Desk, key: string, source: string) => {
    const shelf = shelves.get(desk) ?? new Map<string, Slot<A>>();
    if (!shelves.has(desk)) {
      shelves.set(desk, shelf);
      desk.shelves.add(shelf);
    }
    const slot = shelf.get(key) ?? {
      asked: 0,
      gate: Semaphore.makeUnsafe(1),
      knows: 0,
      source,
      turn: 0,
    };
    // The newest last.
    shelf.delete(key);
    shelf.set(key, slot);
    for (const old of [...shelf.keys()].slice(0, shelf.size - MOST)) {
      shelf.delete(old);
    }
    return slot;
  };

  /** The older answer in place of a failure that will pass. */
  const orLast = (slot: Slot<A>, failure: ItemsFailed) =>
    slot.answer === undefined || !willPass(failure)
      ? Effect.fail(failure)
      : Effect.succeed<Got<A>>({
          ...slot.answer,
          late: { problem: problemOf(failure), since: stamp(slot.answer.at) },
        });

  /** The answer to a question of `who`, asked of the service only when nobody has a good one. */
  const read = <R>(
    who: Who,
    question: string,
    {
      age,
      fresh = false,
      isFixed = false,
      isList = false,
      keepFrom = 0,
    }: Asked,
    ask: Effect.Effect<A, ItemsFailed, R>
  ) =>
    Effect.gen(function* readKept() {
      const desk = yield* deskOf;
      const slot = slotOf(desk, `${who.source}\n${question}`, who.source);
      slot.turn += 1;
      const began = slot.turn;
      (yield* Parts)?.add(slot);
      return yield* Effect.gen(function* readOnce(): Effect.fn.Return<
        Got<A>,
        ItemsFailed,
        IIIWorker | R
      > {
        const now = yield* Clock.currentTimeMillis;
        const { answer, failed } = slot;
        const isNew =
          answer !== undefined &&
          (isFixed ||
            Math.max(answer.at, slot.knows) >= changedAt(desk, who.host)) &&
          (slot.asked > began ||
            (!fresh && now - answer.at < age && answer.at >= keepFrom));
        if (isNew) {
          return answer;
        }
        // Somebody asked while this one waited, and got none.
        if (failed !== undefined && failed.turn > began) {
          return yield* orLast(slot, failed.failure);
        }
        const hold = yield* holdOf(who.source, isList);
        if (hold !== undefined) {
          return yield* orLast(slot, hold.failure);
        }
        slot.turn += 1;
        const { turn } = slot;
        return yield* ask.pipe(
          // What it reads for itself is no part of the whole.
          Effect.provideService(Parts, undefined),
          Effect.matchEffect({
            onFailure: (failure) =>
              Effect.suspend(() => {
                // Whoever came while the service was asked gets the same.
                slot.turn += 1;
                slot.failed = { failure, turn: slot.turn };
                // Nor may it come back once the service only fails to answer.
                if (!willPass(failure)) {
                  delete slot.answer;
                }
                return orLast(slot, failure);
              }),
            onSuccess: (value) =>
              Effect.sync((): Got<A> => {
                slot.answer = { at: now, value };
                slot.asked = turn;
                delete slot.failed;
                return slot.answer;
              }),
          })
        );
      }).pipe((once) => slot.gate.withPermit(once));
    });

  return Object.assign(read, {
    /** Every answer that is kept, with whose it is and when the service was asked for it. */
    kept: deskOf.pipe(
      Effect.map((desk) =>
        [...(shelves.get(desk)?.values() ?? [])].flatMap(
          ({ answer, source }): Known<A>[] =>
            answer === undefined ? [] : [{ ...answer, source }]
        )
      )
    ),
  });
};
