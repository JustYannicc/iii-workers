import { reserveUnits, scaledBalance } from "./projection.ts";
import type { Balance, ProjectionReplayRequest } from "./projection.ts";
import { replayPosition } from "./reading-order.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, weeklyOnly } from "./readings.ts";
import { candidates } from "./replay-inventory.ts";
import type { ObservedRoute, Step } from "./replay-inventory.ts";

interface Credit extends Balance {
  readonly refill: number;
  resetAt: number;
  minutes: number;
}

interface Slot {
  readonly source: number;
  readonly credits: Credit[];
  readonly weekly: boolean;
  rank: number;
  streams: number;
  score: number;
}

/** The first load that no account could take, as the general replay says it. */
interface Miss {
  readonly at: number;
  readonly indivisible: boolean;
  readonly shared: boolean;
  readonly saturated: boolean;
}

type Trial = Pick<
  ProjectionReplayRequest,
  "accountCount" | "reserve" | "headcount"
>;

const independentSlots = (
  first: Step,
  trial: Trial,
  reference: string | undefined
) => {
  const accounts = new Set(first.routes.map((route) => route.account));
  if (accounts.size !== first.routes.length) {
    return;
  }
  const template = first.routes.findIndex((r) => r.account === reference);
  const names = new Set<string>();
  const buckets = new Set<string>();
  const slots: Slot[] = [];
  const inventory = candidates(first, trial.accountCount, reference);
  for (const [index, route] of inventory.entries()) {
    if (!route.account || names.has(route.account) || !route.windows.length) {
      return;
    }
    names.add(route.account);
    const credits: Credit[] = [];
    for (const w of route.windows) {
      if (!w.bucket || buckets.has(w.bucket) || !positive(w.limit)) {
        return;
      }
      buckets.add(w.bucket);
      const held = reserveUnits(w.limit, trial.reserve);
      credits.push({
        refill: Math.max(0, w.limit - held),
        remaining: Math.max(0, w.remaining - held),
        enrolled: 1,
        resetAt: w.resetAt,
        minutes: 1,
      });
    }
    slots.push({
      source: index < first.routes.length ? index : template,
      credits,
      weekly: weeklyOnly(route),
      rank: index,
      streams: 0,
      score: 0,
    });
  }
  // Match select's stable locale order, including generated clone identities.
  const ordered = inventory
    .map(({ account }, index) => ({ account, index }))
    .toSorted((a, b) => a.account.localeCompare(b.account));
  for (const [rank, key] of ordered.entries()) {
    const slot = slots[key.index];
    if (!slot) {
      return;
    }
    slot.rank = rank;
  }
  return slots;
};

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const fresh = (at: number, now: number) =>
  positive(at) && at <= now && now - at <= DEFAULT_MAX_SAMPLE_GAP_MS;

// Private bucket identity and protected selector position must stay fixed.
// A late change discards this trial's private balances, including clone state.
const compatible = (
  before: ObservedRoute,
  route: ObservedRoute,
  step: Step,
  unit: string
) =>
  route.provider === before.provider &&
  route.account === before.account &&
  route.model === before.model &&
  replayPosition(route) === replayPosition(before) &&
  route.billing === "quota" &&
  route.connected &&
  route.healthy &&
  !("inactive" in route) &&
  fresh(route.observedAt, step.at) &&
  positive(route.maxStreams) &&
  Number.isSafeInteger(route.streams) &&
  route.streams >= 0 &&
  weeklyOnly(route) === weeklyOnly(before) &&
  route.windows.length === before.windows.length &&
  route.windows.every((w, i) => {
    const original = before.windows[i];
    return (
      original !== undefined &&
      original.bucket === w.bucket &&
      original.limit === w.limit &&
      w.unit === unit &&
      w.kind === "quota" &&
      !w.shared &&
      w.reserved === 0 &&
      positive(w.limit * step.enrolled) &&
      fresh(w.observedAt, step.at) &&
      positive(w.periodMs) &&
      positive(w.resetAt) &&
      w.resetAt > step.at &&
      w.resetAt - w.observedAt <= w.periodMs
    );
  });

const refresh = (step: Step, slots: Slot[]) => {
  for (const [index, slot] of slots.entries()) {
    const route = step.routes[slot.source];
    if (!route) {
      return false;
    }
    slot.streams = index < step.routes.length ? route.streams : 0;
    if (slot.streams >= route.maxStreams) {
      return false;
    }
    for (let j = 0; j < slot.credits.length; j += 1) {
      const credit = slot.credits[j];
      const w = route.windows[j];
      if (!credit || !w) {
        return false;
      }
      if (credit.resetAt <= step.at) {
        credit.remaining = credit.refill;
        credit.enrolled = 1;
        credit.remainder = undefined;
        credit.resetAt = w.resetAt;
      }
      // The original selector only rescales when a load reaches this model.
      if (step.work.length) {
        const remaining = scaledBalance(credit, step.enrolled);
        if (
          credit.enrolled !== step.enrolled ||
          !Number.isSafeInteger(remaining) ||
          remaining < 0 ||
          remaining > w.limit * step.enrolled
        ) {
          return false;
        }
        credit.minutes = Math.max(1, (w.resetAt - step.at) / 60_000);
      }
    }
  }
  return true;
};

// Same division order as pool-routing. Equal estimates share a heap.
// Only the selected slot loses credit, so its score can only fall.
const score = (slot: Slot, units: number) => {
  let rate = Number.POSITIVE_INFINITY;
  for (const credit of slot.credits) {
    if (credit.remaining < units) {
      return 0;
    }
    rate = Math.min(rate, credit.remaining / units / credit.minutes);
  }
  return rate;
};

const ahead = (a: Slot, b: Slot) =>
  a.score > b.score ||
  (a.score === b.score &&
    (a.streams < b.streams || (a.streams === b.streams && a.rank < b.rank)));

const sink = (heap: Slot[], start: number) => {
  let index = start;
  const slot = heap[index];
  if (!slot) {
    return;
  }
  while (true) {
    const left = index * 2 + 1;
    const a = heap[left];
    const b = heap[left + 1];
    if (!a) {
      break;
    }
    const right = b !== undefined && ahead(b, a);
    const child = right ? b : a;
    if (!ahead(child, slot)) {
      break;
    }
    heap[index] = child;
    index = right ? left + 1 : left;
  }
  heap[index] = slot;
};

// Work measured without a shorter limit fits only accounts without one.
const bestFor = (heap: readonly Slot[], weekly: boolean) => {
  if (!weekly) {
    return 0;
  }
  let found = -1;
  for (const [index, slot] of heap.entries()) {
    const best = heap[found];
    if (slot.weekly && (!best || ahead(slot, best))) {
      found = index;
    }
  }
  return found;
};

// Every balance is private and no account is out of streams, so only these
// reasons are left. More copies cannot split a load above every full account.
const missOf = (
  heap: readonly Slot[],
  step: Step,
  weekly: boolean,
  units: number,
  reference: string | undefined
): Miss => ({
  at: step.at,
  indivisible: heap.every(
    (slot) =>
      (weekly && !slot.weekly) ||
      slot.credits.some((credit) => units > credit.refill * step.enrolled)
  ),
  saturated:
    weekly &&
    !step.routes.some((r) => r.account === reference && weeklyOnly(r)),
  shared: false,
});

// Undefined where the general replay has to decide.
const place = (
  heap: Slot[],
  step: Step,
  headcount: number,
  unit: string,
  model: string,
  reference: string | undefined
): Miss | null | undefined => {
  let previous = 0;
  for (const load of step.work) {
    const amount = load.amount[unit];
    if (load.model !== model || amount === undefined) {
      return;
    }
    for (let left = headcount; left > 0; left -= step.enrolled) {
      const units = amount * Math.min(step.enrolled, left);
      if (!positive(units)) {
        return;
      }
      if (units !== previous) {
        for (const slot of heap) {
          slot.score = score(slot, units);
        }
        for (let i = Math.floor(heap.length / 2) - 1; i >= 0; i -= 1) {
          sink(heap, i);
        }
        previous = units;
      }
      const index = bestFor(heap, load.weeklyOnly === true);
      const best = heap[index];
      if (!best || best.score <= 0) {
        return missOf(heap, step, load.weeklyOnly === true, units, reference);
      }
      for (const credit of best.credits) {
        credit.remaining -= units;
      }
      best.score = score(best, units);
      sink(heap, index);
    }
  }
  return null;
};

// How many steps from the first one keep to private quotas of the same
// accounts. No trial changes that, so it is checked once for all of them.
const supportedSteps = (steps: readonly Step[], first: Step, unit: string) => {
  const end = steps.findIndex(
    (step) =>
      !positive(step.enrolled) ||
      step.routes.length !== first.routes.length ||
      !step.routes.every((route, i) => {
        const before = first.routes[i];
        return before !== undefined && compatible(before, route, step, unit);
      })
  );
  return end === -1 ? steps.length : end;
};

/** Places the work of one trial after the other on independent accounts. Null
 * says that all of it fits. Undefined leaves the trial to the general replay,
 * which owns everything but private quotas. */
export const independentPlacement = (
  steps: readonly Step[],
  reference: string | undefined
) => {
  const [first] = steps;
  const model = first?.routes[0]?.model;
  const unit = first?.routes[0]?.windows[0]?.unit;
  let supported: number | undefined;
  return (trial: Trial): Miss | null | undefined => {
    if (
      !first ||
      !unit ||
      model === undefined ||
      !positive(trial.headcount) ||
      first.routes.some((r) => r.model !== model)
    ) {
      return;
    }
    const slots = independentSlots(first, trial, reference);
    if (!slots) {
      return;
    }
    supported ??= supportedSteps(steps, first, unit);
    const heap = [...slots];
    for (const [index, step] of steps.entries()) {
      if (
        index >= supported ||
        trial.headcount > 10_000 * step.enrolled ||
        !refresh(step, slots)
      ) {
        return;
      }
      const miss = place(heap, step, trial.headcount, unit, model, reference);
      if (miss !== null) {
        return miss;
      }
    }
    return null;
  };
};
