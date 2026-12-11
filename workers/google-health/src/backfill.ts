// The backfill: each type's history below the frontier, a page at a time, newest first, then
// total calories rolled up down to the oldest day any type had a point on.
import { Effect } from "effect";

import { earlierOf, keep, ROLL_UP_DAYS, sizeOf } from "./batch.ts";
import type { Batch, Context } from "./batch.ts";
import type { State } from "./cursor.ts";
import { listPoints, rollUp } from "./google.ts";
import { addDays } from "./points.ts";
import { dayOfPoint, PULLED, TOTAL, totalOf } from "./records.ts";
import type { Pulled } from "./records.ts";
import { dayFilter } from "./types.ts";

const ALL = [...PULLED.map((each) => each.type), TOTAL.type];

/** Types whose history is still to be read. */
export const backfillLeft = (state: State) =>
  ALL.filter((type) => !state.done.includes(type)).length;

const markDone = (state: State, type: string) => {
  state.done.push(type);
  state.back = Object.fromEntries(
    Object.entries(state.back).filter(([each]) => each !== type)
  );
};

// Total calories below the frontier, down to the oldest day any type had a point on, or the
// backfillFrom setting. A stretch Google answers in pages is read on with its page token.
export const backTotal = (state: State, batch: Batch, context: Context) =>
  Effect.gen(function* totalling() {
    const { earliest } = context;
    const lowest =
      state.oldest !== undefined &&
      earliest !== undefined &&
      earliest > state.oldest
        ? earliest
        : state.oldest;
    const at = state.back[TOTAL.type];
    const before = at?.before ?? state.frontier;
    if (lowest === undefined || before <= lowest) {
      markDone(state, TOTAL.type);
      return;
    }
    const reach = addDays(before, -ROLL_UP_DAYS);
    const start = reach < lowest ? lowest : reach;
    const page = yield* rollUp({
      account: context.account,
      before,
      from: start,
      pageToken: at?.token,
      type: TOTAL.type,
    });
    batch.account = page.account;
    keep(batch, TOTAL.type, page.days.flatMap(totalOf), page.days.length);
    if (page.next !== undefined) {
      state.back[TOTAL.type] = { before, token: page.next };
      return;
    }
    state.back[TOTAL.type] = { before: start };
    if (start <= lowest) {
      markDone(state, TOTAL.type);
    }
  });

const oldestOf = (days: readonly (string | undefined)[]) => {
  let oldest: string | undefined;
  for (const day of days) {
    if (day !== undefined && (oldest === undefined || day < oldest)) {
      oldest = day;
    }
  }
  return oldest;
};

// A page of a type's history below where its backfill stands, newest first, with no lower bound
// but the backfillFrom setting: an empty stretch costs nothing. Only a page without a next page
// token ends it: Google may answer a page with no points and a token, and that is read on.
export const backList = (
  pulled: Pulled,
  state: State,
  batch: Batch,
  context: Context
) =>
  Effect.gen(function* backfilling() {
    const { earliest } = context;
    const at = state.back[pulled.type] ?? { before: state.frontier };
    if (earliest !== undefined && at.before <= earliest) {
      markDone(state, pulled.type);
      return;
    }
    const page = yield* listPoints({
      account: context.account,
      filter: dayFilter(pulled.type, earliest, at.before),
      pageSize: sizeOf(pulled.type, context.tuned),
      pageToken: at.token,
      type: pulled.type,
    });
    batch.account = page.account;
    keep(
      batch,
      pulled.type,
      page.points.flatMap(pulled.records),
      page.points.length
    );
    const oldest = oldestOf(
      page.points.map((point) => dayOfPoint(point, pulled.type))
    );
    if (oldest !== undefined) {
      state.oldest =
        state.oldest === undefined ? oldest : earlierOf(state.oldest, oldest);
    }
    if (page.next === undefined) {
      markDone(state, pulled.type);
      return;
    }
    // Read on below the oldest day seen, that day again included; when the whole page was on
    // one day, or had no points, that would not move, so Google's page token carries on instead.
    const below = oldest === undefined ? undefined : addDays(oldest, 1);
    state.back[pulled.type] =
      below !== undefined && below < at.before
        ? { before: below }
        : { before: at.before, token: page.next };
  });
