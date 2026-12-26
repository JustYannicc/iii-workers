// The question, its reminder, and the answer. The question's key and the reminder's key carry the
// visit, so a record that comes back to the same question asks it again, and an answer to an
// older question changes nothing.
import { Clock, Duration, Effect, Option } from "effect";
import { failureKind } from "iii-effect";

import { isAsk } from "./declare.ts";
import type { AskStage } from "./declare.ts";
import {
  contextOf,
  dataOf,
  holds,
  millis,
  move,
  neverStarted,
  newToken,
  ranAlready,
  same,
  unserved,
  whileHeld,
} from "./runtime.ts";
import type { Runtime } from "./runtime.ts";
import type { Stored } from "./store.ts";

const REMIND_TIMEOUT = "2 minutes";
const REMIND_RETRY = Duration.seconds(30);
const UNSERVED_RETRY = Duration.seconds(1);

export const raise = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  stage: AskStage<D, string, R>
) =>
  Effect.gen(function* raiseQuestion() {
    const question = stage.ask(
      yield* dataOf(rt, record),
      contextOf(rt, record)
    );
    // Handed to the author's `askWith`. Raised again after a crash with the same key: whatever
    // reaches the person should keep one question per key.
    yield* rt.askWith({
      answerWith: rt.answerId,
      key: `${rt.id}/${record.key}/${record.visit}`,
      options: [...question.options],
      title: question.title,
      ...(question.body === undefined ? {} : { body: question.body }),
    });
    yield* rt.store.update(record.key, same(record), (stored) => ({
      ...stored,
      raised: true,
    }));
  });

/**
 * Send the reminder: claimed first, marked after, so a crash in between sends it again with the
 * same key; or, `at-most-once`, marked when claimed, so it is never sent twice and may be lost.
 */
export const remind = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  stage: AskStage<D, string, R>
) =>
  Effect.gen(function* sendReminder() {
    const reminder = stage.remind;
    if (reminder === undefined) {
      return;
    }
    const atMostOnce = reminder.delivery === "at-most-once";
    const mine = newToken(rt);
    rt.running.add(mine);
    yield* Effect.gen(function* claimed() {
      // Read just before the claim: raising the question may have taken a while.
      const claimAt = yield* Clock.currentTimeMillis;
      const claim = yield* rt.store.update(
        record.key,
        (other) =>
          same(record)(other) &&
          other.reminded !== true &&
          !holds(rt, other.reminding, claimAt),
        (stored) => ({
          ...stored,
          reminding: { owner: mine, until: claimAt + rt.leaseMillis },
          ...(atMostOnce ? { reminded: true } : {}),
        })
      );
      if (Option.isNone(claim)) {
        return;
      }
      const renew = (until: number) =>
        rt.store
          .update(
            record.key,
            (other) => same(record)(other) && other.reminding?.owner === mine,
            (stored) => ({ ...stored, reminding: { owner: mine, until } })
          )
          .pipe(Effect.map(Option.isSome));
      const data = yield* dataOf(rt, claim.value);
      // Built inside, so nothing of the reminder runs when it is refused at its start.
      const work = Effect.suspend(() =>
        reminder.run(data, contextOf(rt, claim.value, "/remind"))
      );
      const sent = yield* whileHeld(
        rt,
        claimAt + rt.leaseMillis,
        renew,
        work.pipe(Effect.timeout(millis(reminder.timeout ?? REMIND_TIMEOUT)))
      ).pipe(Effect.exit);
      // Only while the claim is still this copy's: a stalled copy must not end another's send.
      const stillMine = (other: Stored) =>
        same(record)(other) && other.reminding?.owner === mine;
      if (sent._tag === "Success") {
        yield* rt.store.update(record.key, stillMine, (stored) => {
          const { reminding: _done, ...kept } = stored;
          return { ...kept, reminded: true };
        });
        return;
      }
      // Nobody served its call, or it never started: either way it was not sent.
      const neverRan =
        unserved(sent.cause, reminder.calls) || neverStarted(sent.cause);
      const ran = ranAlready(sent.cause, reminder.calls);
      const lost = ran || (atMostOnce && !neverRan);
      const why = ran ? "its call ran" : "at most once";
      yield* Effect.logWarning(
        `${rt.id}: reminder for ${record.key} failed${lost ? `, and is not sent again (${why})` : ""}: ${failureKind(sent.cause)}`
      );
      yield* rt.store.update(record.key, stillMine, (stored) => {
        const { reminding: _other, reminded: _sent, ...unclaimed } = stored;
        return lost ? { ...unclaimed, reminded: true } : unclaimed;
      });
      if (!lost) {
        // A call that reached no function is tried again soon: its worker is on its way back. One
        // that never started waits as a failure does: its state worker is slow, and soon again
        // would only add to its load.
        const pause =
          neverRan && !neverStarted(sent.cause) ? UNSERVED_RETRY : REMIND_RETRY;
        yield* rt.arm(
          record.key,
          (yield* Clock.currentTimeMillis) + Duration.toMillis(pause)
        );
      }
    }).pipe(Effect.ensuring(Effect.sync(() => rt.running.delete(mine))));
  });

/** The person's answer to this visit's question. An answer to an older question changes nothing. */
export const answer = <D, R>(
  rt: Runtime<D, R>,
  itemKey: string,
  given: { choice: string; text?: string | undefined }
) =>
  Effect.gen(function* answerQuestion() {
    const prefix = `${rt.id}/`;
    const cut = itemKey.lastIndexOf("/");
    if (!itemKey.startsWith(prefix) || cut <= prefix.length) {
      return "not ours";
    }
    const key = itemKey.slice(prefix.length, cut);
    const visit = Number(itemKey.slice(cut + 1));
    const found = yield* rt.store.get(key);
    if (Option.isNone(found)) {
      return "gone";
    }
    const record = found.value;
    const stage = rt.stages[record.stage];
    if (
      !isAsk(stage) ||
      record.visit !== visit ||
      record.endedAt !== undefined
    ) {
      return "already answered";
    }
    const data = yield* dataOf(rt, record);
    // An answer that is not one of the question's options moves nothing.
    if (
      !stage.ask(data, contextOf(rt, record)).options.includes(given.choice)
    ) {
      return "not one of the options";
    }
    const next = stage.answer(data, given);
    return (yield* move(rt, record, next)) ? next.to : "already answered";
  });
