// The snoozed conversations of an account go back to the inbox right before connect removes it:
// afterwards nobody can ask Gmail for it any more, and they would stay archived. connect asks once
// the person has agreed, and removes the account whatever is answered; the rows themselves go with
// it (forgetting.ts).
import { BEFORE_REMOVAL_SECONDS, fromConnect } from "connect/removal-costs";
import { Context, Effect, Fiber } from "effect";
import type { Duration } from "effect";
import { EvlogLogger, implement, saidOnce } from "iii-effect";
import { isSameAccount } from "iii-effect-adapters/owner";

import { beforeAccountRemoval } from "./contracts.ts";
import { passing } from "./rows.ts";
import { isNotPutBack, putBackOnce, rows } from "./snooze.ts";

/** What connect waits, less the time to answer it: a reference so that a test need not wait it out. */
export const Within = Context.Reference<Duration.Input>(
  "gmail/before-removal/Within",
  { defaultValue: () => `${BEFORE_REMOVAL_SECONDS - 3} seconds` }
);

/** Conversations begun at once, as for any other change of several (modify.ts); slow ones add up. */
const AT_ONCE = 5;

/** How long one try holds up the others: a slow one goes on beside them, and is never cut off. */
const HOLDS_UP = "1 second";

/** For what is still under way at the end to be stopped, and its row to say so. */
const TO_STOP = "1 second";

/** Between two rounds. */
const PAUSE = "1 second";

/** What may still hold a conversation out of the inbox: the others are back or were called off. */
const ARCHIVED = new Set(["waiting", "returning", "failed"]);

/** The snoozes whose conversation may still be archived, with whose each is. */
const archived = rows.entries.pipe(
  Effect.map((entries) => entries.filter(({ row }) => ARCHIVED.has(row.status)))
);

/** Briefly in the way: in other hands, no answer in time, or Gmail unwell. */
const isWorthAgain = (failure: {
  readonly _tag: string;
  readonly status?: number;
}) => failure._tag === "UnderWay" || passing(failure);

export const beforeAccountRemovalLive = implement(
  beforeAccountRemoval,
  ({ account, ...asked }) =>
    Effect.gen(function* putAllBack() {
      yield* fromConnect;
      const theirs = archived.pipe(
        Effect.map((entries) =>
          entries.filter(
            ({ owner }) => owner !== undefined && isSameAccount(owner, asked)
          )
        )
      );
      /** Those the dialog said were not put back when they were due. */
      const failedBefore = new Set<string>();
      const tries: Fiber.Fiber<void>[] = [];
      yield* Effect.gen(function* tryAll() {
        const mine = new Map<string, string | undefined>();
        const givenUp = new Set<string>();
        const underWay = new Set<string>();
        /** Those of a round that are worth another try. */
        const again = new Set<string>();
        const tryOne = (id: string) =>
          putBackOnce(id, account, mine).pipe(
            Effect.catchIf(isWorthAgain, () =>
              Effect.sync(() => {
                again.add(id);
              })
            ),
            // What cannot be put back is said, and given up: it holds up no other.
            saidOnce(`putting back snooze ${id}`, { say: "kind" }),
            Effect.flatMap((tried) =>
              tried._tag === "Some"
                ? Effect.void
                : Effect.sync(() => {
                    givenUp.add(id);
                  })
            ),
            Effect.ensuring(
              Effect.sync(() => {
                underWay.delete(id);
              })
            )
          );
        // In rounds, so that one that cannot finish keeps no other from its try. Read anew each
        // time, for what was snoozed meanwhile.
        for (let first = true; ;) {
          const read = yield* theirs.pipe(
            saidOnce("reading the snoozes to put back", { say: "kind" })
          );
          if (read._tag === "None") {
            // The tries under way go on; the list is asked for again.
            yield* Effect.sleep(PAUSE);
            continue;
          }
          const found = read.value;
          if (first) {
            first = false;
            for (const { row } of found) {
              if (isNotPutBack(row)) {
                failedBefore.add(row.id);
              }
            }
          }
          const open = found.filter(({ row }) => !givenUp.has(row.id));
          if (open.length === 0) {
            return;
          }
          again.clear();
          yield* Effect.forEach(
            open.filter(({ row }) => !underWay.has(row.id)),
            ({ row }) =>
              Effect.gen(function* start() {
                underWay.add(row.id);
                const one = yield* Effect.forkDetach(tryOne(row.id));
                tries.push(one);
                yield* Fiber.await(one).pipe(Effect.timeoutOption(HOLDS_UP));
              }),
            { concurrency: AT_ONCE, discard: true }
          );
          if (again.size + underWay.size > 0) {
            yield* Effect.sleep(PAUSE);
          }
        }
      }).pipe(
        Effect.timeoutOption(yield* Within),
        // However this ends, no try goes on after it: the account is about to go.
        Effect.ensuring(
          Effect.suspend(() => Fiber.interruptAll(tries)).pipe(
            Effect.interruptible,
            Effect.timeoutOption(TO_STOP)
          )
        )
      );
      // Counted from what is stored, not from what this did: a run may have put one back meanwhile.
      const left = yield* theirs;
      const known = left.filter(({ row }) => failedBefore.has(row.id)).length;
      const counts = {
        conversations: left.length - known,
        not_put_back: known,
      };
      (yield* EvlogLogger).set({ gmail: { before_removal: counts } });
      // A waiting one that does not say whose it is may be this account's: that is no count.
      const isUnsure = (yield* archived).some(
        ({ owner, row }) => owner === undefined && row.status === "waiting"
      );
      return { counts: isUnsure ? { not_put_back: known } : counts };
    })
);
