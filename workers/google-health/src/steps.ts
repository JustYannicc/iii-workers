// The steps of a pull, one request each: a page of a type over the pass's days, a roll-up of
// total calories, or a page of a type's history below where its backfill stands. Each moves the
// cursor's state on and adds to the batch; cursor.ts says what the state means.
import { Effect } from "effect";
import type { HealthRecord, Window } from "health/contracts";

import { passDays } from "./cursor.ts";
import type { State } from "./cursor.ts";
import { listPoints, rollUp } from "./google.ts";
import { addDays } from "./points.ts";
import { dayOfPoint, PULLED, TOTAL, totalOf } from "./records.ts";
import type { Pulled } from "./records.ts";
import type { Settings } from "./settings.ts";
import { dayFilter } from "./types.ts";
import { MOST_WORN, noteWorn, wearOf, WORN_FROM } from "./wear.ts";
import type { Worn } from "./wear.ts";

/** The most records one answer carries: one engine message. */
export const MOST = 5000;
/** Google answers at most 25 sleep or exercise sessions a page, and rolls up 14 days at most. */
const SESSIONS = 25;
const ROLL_UP_DAYS = 14;

/** What one pull works with. */
export interface Context {
  readonly account: string | undefined;
  readonly now: number;
  readonly today: string;
  readonly earliest: string | undefined;
  readonly tuned: Settings;
}

/** What one pull has gathered so far. */
export interface Batch {
  account?: string;
  readonly records: HealthRecord[];
  readonly complete: Window[];
  readonly types: Record<string, number>;
  /** Pass steps begun on their first page in this batch: only they may be declared complete. */
  readonly whole: Set<number>;
  skipped: number;
  /** A pass finished in this batch, so no other starts in it. */
  passed: boolean;
  /** Worn minutes from the pass's steps, handed in when those days came whole. */
  readonly worn: Worn;
}

export const newBatch = (): Batch => ({
  complete: [],
  passed: false,
  records: [],
  skipped: 0,
  types: {},
  whole: new Set(),
  worn: new Map(),
});

export type Step =
  | { readonly kind: "list"; readonly pulled: Pulled; readonly pass: boolean }
  | { readonly kind: "total"; readonly pass: boolean };

const sizeOf = (type: string, tuned: Settings, pass = false) => {
  if (type === "sleep" || type === "exercise") {
    return SESSIONS;
  }
  if (pass && type === WORN_FROM) {
    // Room for the wear time the pass's last page of steps adds.
    return Math.min(tuned.pageSize, MOST - MOST_WORN);
  }
  return type === "heart-rate-variability"
    ? Math.floor(tuned.pageSize / 2)
    : tuned.pageSize;
};

/** The most records a step can add: heart-rate variability gives two per point. */
export const roomFor = (step: Step, tuned: Settings) => {
  if (step.kind === "total") {
    return ROLL_UP_DAYS;
  }
  const size = sizeOf(step.pulled.type, tuned, step.pass);
  if (step.pass && step.pulled.type === WORN_FROM) {
    return size + MOST_WORN;
  }
  return step.pulled.type === "heart-rate-variability" ? size * 2 : size;
};

const ALL = [...PULLED.map((each) => each.type), TOTAL.type];

/** Types whose history is still to be read. */
export const backfillLeft = (state: State) =>
  ALL.filter((type) => !state.done.includes(type)).length;

/** Whether another pull now would find more. */
export const hasMore = (state: State) =>
  state.pass !== undefined || backfillLeft(state) > 0;

const startPass = (state: State, batch: Batch, context: Context) => {
  const { last } = state;
  const due =
    last === undefined ||
    backfillLeft(state) === 0 ||
    context.now - last.at >= context.tuned.rereadEveryMinutes * 60_000;
  if (state.pass === undefined && !batch.passed && due) {
    state.pass = {
      ...passDays(context.today, context.tuned.rereadDays, last?.to),
      step: 0,
    };
  }
};

/** What to read next: the pass when one is due or under way, then history, then nothing. */
export const nextStep = (
  state: State,
  batch: Batch,
  context: Context
): Step | undefined => {
  startPass(state, batch, context);
  if (state.pass !== undefined) {
    const pulled = PULLED[state.pass.step];
    return pulled === undefined
      ? { kind: "total", pass: true }
      : { kind: "list", pass: true, pulled };
  }
  const pulled = PULLED.find((each) => !state.done.includes(each.type));
  if (pulled !== undefined) {
    return { kind: "list", pass: false, pulled };
  }
  return state.done.includes(TOTAL.type)
    ? undefined
    : { kind: "total", pass: false };
};

/** The page token a step sends, so a refused one can be dropped. */
export const tokenOf = (step: Step, state: State) => {
  if (step.pass) {
    return state.pass?.token;
  }
  return step.kind === "list" ? state.back[step.pulled.type]?.token : undefined;
};

/** Read a stretch again from its start after Google refused its page token. */
export const dropToken = (step: Step, state: State, batch: Batch) => {
  if (step.pass && state.pass !== undefined) {
    delete state.pass.token;
    batch.whole.add(state.pass.step);
  } else if (step.kind === "list") {
    const at = state.back[step.pulled.type];
    if (at !== undefined) {
      delete at.token;
    }
  }
};

const keep = (
  batch: Batch,
  type: string,
  got: readonly HealthRecord[],
  read: number
) => {
  batch.records.push(...got);
  if (got.length > 0) {
    batch.types[type] = (batch.types[type] ?? 0) + got.length;
  }
  batch.skipped += Math.max(0, read - got.length);
};

const markDone = (state: State, type: string) => {
  state.done.push(type);
  state.back = Object.fromEntries(
    Object.entries(state.back).filter(([each]) => each !== type)
  );
};

const finishPassStep = (
  state: State,
  batch: Batch,
  windows: Pulled["windows"]
) => {
  const { pass } = state;
  if (pass === undefined) {
    return;
  }
  if (batch.whole.has(pass.step)) {
    batch.complete.push(
      ...windows.map((each) => ({ ...each, from: pass.from, to: pass.to }))
    );
  }
  delete pass.token;
  pass.step += 1;
};

const passList = (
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
    if (pass.token === undefined) {
      batch.whole.add(pass.step);
    }
    const page = yield* listPoints({
      account: context.account,
      filter: dayFilter(pulled.type, pass.from, addDays(pass.to, 1)),
      pageSize: sizeOf(pulled.type, context.tuned, true),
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
    if (page.next === undefined) {
      if (pulled.type === WORN_FROM && batch.whole.has(pass.step)) {
        const wear = wearOf(batch.worn);
        keep(batch, "wear-time", wear, wear.length);
      }
      finishPassStep(state, batch, pulled.windows);
    } else {
      pass.token = page.next;
    }
  });

const earlierOf = (a: string, b: string) => (b < a ? b : a);

const passTotal = (state: State, batch: Batch, context: Context) =>
  Effect.gen(function* totalling() {
    const { pass } = state;
    if (pass === undefined) {
      return;
    }
    if (pass.token === undefined) {
      batch.whole.add(pass.step);
    }
    const start = pass.token ?? pass.from;
    const end = addDays(pass.to, 1);
    const before = earlierOf(end, addDays(start, ROLL_UP_DAYS));
    const page = yield* rollUp({
      account: context.account,
      before,
      from: start,
      type: TOTAL.type,
    });
    batch.account = page.account;
    keep(batch, TOTAL.type, page.days.flatMap(totalOf), page.days.length);
    if (before < end) {
      pass.token = before;
      return;
    }
    finishPassStep(state, batch, TOTAL.windows);
    state.last = { at: context.now, to: pass.to };
    delete state.pass;
    batch.passed = true;
  });

// Total calories below the pass: from the frontier down to the oldest day any type had a point
// on, or the backfillFrom setting.
const backTotal = (state: State, batch: Batch, context: Context) =>
  Effect.gen(function* totalling() {
    const { earliest } = context;
    const lowest =
      state.oldest !== undefined &&
      earliest !== undefined &&
      earliest > state.oldest
        ? earliest
        : state.oldest;
    const before = state.back[TOTAL.type]?.before ?? state.frontier;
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
      type: TOTAL.type,
    });
    batch.account = page.account;
    keep(batch, TOTAL.type, page.days.flatMap(totalOf), page.days.length);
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
// but the backfillFrom setting: an empty stretch costs nothing.
const backList = (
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
    if (page.next === undefined || oldest === undefined) {
      markDone(state, pulled.type);
      return;
    }
    // Read on below the oldest day seen, that day again included; when the whole page was on
    // one day, that would not move, so Google's page token carries on instead.
    const below = addDays(oldest, 1);
    state.back[pulled.type] =
      below < at.before
        ? { before: below }
        : { before: at.before, token: page.next };
  });

/** Send the step's one request and move the state on. */
export const runStep = (
  step: Step,
  state: State,
  batch: Batch,
  context: Context
) => {
  if (step.kind === "total") {
    return step.pass
      ? passTotal(state, batch, context)
      : backTotal(state, batch, context);
  }
  return step.pass
    ? passList(step.pulled, state, batch, context)
    : backList(step.pulled, state, batch, context);
};
