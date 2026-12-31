// What a person should hear of the keeper without asking: a login that went to somebody else than
// iii's browser, something in the vault that is no login, a key somebody tried to hand in, and that
// no login can be filled in at the moment. A login they picked themselves is none of it.
import { Clock, Context, Effect, Layer, Result } from "effect";
import { call, EvlogLogger, implement, observe } from "iii-effect";

import { notifyPerson, withdrawNotice } from "./callees.ts";
import { loginNews } from "./contracts.ts";
import { findAtKeeper, Keeper, statusAtKeeper } from "./keeper.ts";
import {
  AWAY,
  begun,
  ended,
  happened,
  heldBack,
  MINUTE,
  notLogins,
  strangers,
} from "./news-due.ts";
import type { Memory, Notice } from "./news-due.ts";

/** A short absence of 1Password mends itself. */
const AWAY_FOR = 30 * MINUTE;
/**
 * The keeper lists a vault only when a login is looked for. This looks for one, so that something
 * that doesn't belong there is seen on a day nobody signs in. It costs two of the keeper's reads.
 */
const LOOK_EVERY = 120 * MINUTE;
const LOOKED_FOR = "https://example.com";
const CONFIRM = "5 seconds";

export class News extends Context.Service<News, Memory>()("onepassword/News") {}

export const newsLayer = Layer.effect(
  News,
  Clock.currentTimeMillis.pipe(
    Effect.map((startedAt) => ({
      awaySince: undefined,
      held: undefined,
      lasting: new Map(),
      lookedAt: Number.NEGATIVE_INFINITY,
      startedAt,
      told: new Set<string>(),
    }))
  )
);

/** One look at the keeper: what the person should hear now, and what is over. */
const look = Effect.gen(function* lookAtKeeper() {
  const memory = yield* News;
  const { stoppedAt, went } = yield* Keeper;
  const now = yield* Clock.currentTimeMillis;
  if (now - memory.lookedAt >= LOOK_EVERY) {
    memory.lookedAt = now;
    yield* findAtKeeper(LOOKED_FOR).pipe(Effect.ignore);
  }
  const answer = yield* Effect.result(statusAtKeeper);
  const status = Result.isSuccess(answer) ? answer.success : undefined;
  const hasNone = Result.isSuccess(answer) && status === undefined;
  const away = !hasNone && (status === undefined || status.away > 0);
  memory.awaySince = away ? (memory.awaySince ?? now) : undefined;
  const isLong =
    memory.awaySince !== undefined && now - memory.awaySince >= AWAY_FOR;
  const holding = new Map<string, Notice>([
    ...(isLong ? [["away", AWAY] as const] : []),
    ...(status === undefined ? [] : notLogins(status)),
  ]);
  return {
    away,
    due: [
      ...(status === undefined ? [] : strangers(memory, status, went())),
      ...begun(memory, now, holding),
      ...(status === undefined
        ? []
        : [
            ...happened(memory, status, stoppedAt()),
            ...heldBack(memory, status, now),
          ]),
    ],
    // A vault that isn't reached isn't in the answer: nothing said of one is over then.
    over: ended(memory, holding, away ? ["away"] : undefined),
  };
});

export const newsLive = implement(loginNews, () =>
  Effect.gen(function* news() {
    const { away, due, over } = yield* look;
    let said = 0;
    for (const { id, noted, notice } of due) {
      // Not taken: the next round says it again, under the same id. notify never tells twice under one.
      const isTaken = yield* call(notifyPerson, {
        ...notice,
        deliveryId: id,
      }).pipe(
        Effect.timeout(CONFIRM),
        Effect.as(true),
        Effect.orElseSucceed(() => false)
      );
      if (isTaken) {
        noted();
        said += 1;
      }
    }
    for (const { id, noted } of over) {
      const isBack = yield* call(withdrawNotice, { deliveryId: id }).pipe(
        Effect.timeout(CONFIRM),
        Effect.as(true),
        Effect.orElseSucceed(() => false)
      );
      if (isBack) {
        noted();
      }
    }
    const log = yield* EvlogLogger;
    log.set({ logins: { keeperAway: away, op: "news", said } });
    return { away, said };
  })
);

/** Every minute, and only with a keeper: nobody else needs iii's cron worker for this. */
export const newsSchedule = Layer.effectDiscard(
  Effect.gen(function* schedule() {
    const { socket } = yield* Keeper;
    if (socket !== undefined) {
      yield* observe(
        { args: { expression: "30 * * * * *" }, function_id: "cron::on-tick" },
        loginNews
      );
    }
  })
);
