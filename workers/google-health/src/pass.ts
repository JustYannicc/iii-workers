// The pass: recent days read again one day at a time, newest first, every type in turn, then the
// day's total calories. A type's day read whole within one answer is declared `complete` for that
// day alone, so a day fits in an answer even where several would not. cursor.ts says which days.
import { Effect } from "effect";
import type { Window } from "health/contracts";

import { backfillLeft } from "./backfill.ts";
import { keep, pageFor } from "./batch.ts";
import type { Batch, Context } from "./batch.ts";
import { passDays } from "./cursor.ts";
import type { State } from "./cursor.ts";
import { listPoints, rollUp } from "./google.ts";
import { addDays } from "./points.ts";
import { PULLED, TOTAL, totalOf } from "./records.ts";
import type { Pulled } from "./records.ts";
import { dayFilter } from "./types.ts";
import { noteWorn, wearOf, WORN_FROM } from "./wear.ts";

/** How often a pass reaches back `lateDays`. */
const LATE_EVERY = 86_400_000;

type Pass = NonNullable<State["pass"]>;

/** One type's read of one day. */
const readOf = (pass: Pass) => `${pass.day}|${pass.step}`;

/** Start a pass when one is due: always once history is done, else every `rereadEveryMinutes`. */
export const startPass = (state: State, batch: Batch, context: Context) => {
  const { now, today, tuned } = context;
  const due =
    state.passedAt === undefined ||
    backfillLeft(state) === 0 ||
    now - state.passedAt >= tuned.rereadEveryMinutes * 60_000;
  if (state.pass !== undefined || batch.passed || !due) {
    return;
  }
  const late = state.lateAt === undefined || now - state.lateAt >= LATE_EVERY;
  const { from, to } = passDays(today, tuned, state.through, late);
  if (late) {
    state.lateAt = now;
  }
  state.pass = { day: to, from, step: 0, to };
};

/** Note a read begun on its first page in this batch, and whether it is the answer's first. */
const begin = (pass: Pass, batch: Batch) => {
  if (pass.token !== undefined) {
    return;
  }
  const read = readOf(pass);
  batch.whole.add(read);
  if (batch.requests === 0) {
    batch.first = read;
  }
};

/** Declare the day whole for the step's windows when it was, and move on to the next read. */
const finishRead = (
  state: State,
  batch: Batch,
  context: Context,
  windows: readonly Omit<Window, "from" | "to">[]
) => {
  const { pass } = state;
  if (pass === undefined) {
    return;
  }
  if (batch.whole.has(readOf(pass))) {
    batch.complete.push(
      ...windows.map((each) => ({ ...each, from: pass.day, to: pass.day }))
    );
  }
  delete pass.token;
  pass.step += 1;
  // Past the types and the day's total calories: the day before, until the pass's first.
  if (pass.step <= PULLED.length) {
    return;
  }
  pass.step = 0;
  pass.day = addDays(pass.day, -1);
  if (pass.day >= pass.from) {
    return;
  }
  state.through = pass.to;
  state.passedAt = context.now;
  delete state.pass;
  batch.passed = true;
};

export const passList = (
  pulled: Pulled,
  state: State,
  batch: Batch,
  context: Context
) =>
  Effect.gen(function* passing() {
    const { pass } = state;
    if (pass === undefined) {
      return;
    }
    const going = pass.token !== undefined;
    if (!going && pulled.type === WORN_FROM) {
      batch.worn.clear();
    }
    begin(pass, batch);
    const page = yield* listPoints({
      account: context.account,
      filter: dayFilter(pulled.type, pass.day, addDays(pass.day, 1)),
      pageSize: pageFor(pulled, context.tuned, batch, going),
      pageToken: pass.token,
      type: pulled.type,
    });
    batch.account = page.account;
    keep(
      batch,
      pulled.type,
      page.points.flatMap(pulled.records),
      page.points.length
    );
    if (pulled.type === WORN_FROM) {
      noteWorn(batch.worn, page.points);
    }
    if (page.next !== undefined) {
      pass.token = page.next;
      return;
    }
    if (pulled.type === WORN_FROM && batch.whole.has(readOf(pass))) {
      const wear = wearOf(batch.worn).filter((each) => each.date === pass.day);
      keep(batch, "wear-time", wear, wear.length);
    }
    finishRead(state, batch, context, pulled.windows);
  });

export const passTotal = (state: State, batch: Batch, context: Context) =>
  Effect.gen(function* totalling() {
    const { pass } = state;
    if (pass === undefined) {
      return;
    }
    begin(pass, batch);
    const page = yield* rollUp({
      account: context.account,
      before: addDays(pass.day, 1),
      from: pass.day,
      pageToken: pass.token,
      type: TOTAL.type,
    });
    batch.account = page.account;
    keep(batch, TOTAL.type, page.days.flatMap(totalOf), page.days.length);
    if (page.next !== undefined) {
      pass.token = page.next;
      return;
    }
    finishRead(state, batch, context, TOTAL.windows);
  });

/**
 * Where the answer ends part-way through a day's read: read that day again from its start in
 * the next answer, where it may fit whole. A read that had an answer to itself and still did not
 * fit never will; it goes on with Google's page token, and that day of that type is not declared.
 */
export const leaveOff = (state: State, batch: Batch, limited: boolean) => {
  const { pass } = state;
  if (pass?.token === undefined) {
    return;
  }
  const read = readOf(pass);
  if (batch.whole.has(read) && (limited || batch.first !== read)) {
    delete pass.token;
  }
};
