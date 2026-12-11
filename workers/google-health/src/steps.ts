// The steps of a pull, one request each: a page of a type's day in the pass (pass.ts), a day's
// total calories, or a page of a type's history below where its backfill stands (backfill.ts).
// Each moves the cursor's state on and adds to the batch; cursor.ts says what the state means.
import { backfillLeft, backList, backTotal } from "./backfill.ts";
import { MOST, MOST_WINDOWS, pageFor, roomFor } from "./batch.ts";
import type { Batch, Context, Step } from "./batch.ts";
import type { State } from "./cursor.ts";
import { passList, passTotal, startPass } from "./pass.ts";
import { PULLED, TOTAL } from "./records.ts";
import type { Settings } from "./settings.ts";

export { backfillLeft } from "./backfill.ts";
export { MOST, newBatch } from "./batch.ts";
export type { Step } from "./batch.ts";
export { leaveOff } from "./pass.ts";

/** Whether another pull now would find more. */
export const hasMore = (state: State) =>
  state.pass !== undefined || backfillLeft(state) > 0;

/**
 * Whether the step's page fits in what is left of the answer: its records and its windows. A
 * pass's read under way goes on while a point still fits; any other step needs a full page.
 */
export const fits = (
  step: Step,
  state: State,
  batch: Batch,
  tuned: Settings
) => {
  if (batch.complete.length + 2 > MOST_WINDOWS) {
    return false;
  }
  if (step.pass && step.kind === "list" && state.pass?.token !== undefined) {
    return pageFor(step.pulled, tuned, batch, true) >= 1;
  }
  return batch.records.length + roomFor(step, tuned) <= MOST;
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

const backOf = (step: Step, state: State) =>
  state.back[step.kind === "total" ? TOTAL.type : step.pulled.type];

/** The page token a step sends, so a refused one can be dropped. */
export const tokenOf = (step: Step, state: State) =>
  step.pass ? state.pass?.token : backOf(step, state)?.token;

/** Read a stretch again from its start after Google refused its page token. */
export const dropToken = (step: Step, state: State) => {
  if (step.pass) {
    delete state.pass?.token;
    return;
  }
  const at = backOf(step, state);
  if (at !== undefined) {
    delete at.token;
  }
};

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
