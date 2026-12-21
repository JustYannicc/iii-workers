import { limit, valueAt } from "./claude-inventory.ts";
import type { Frame, Slot } from "./claude-inventory.ts";
import type { Step } from "./claude-usage.ts";
import { reserveUnits, scaledBalance } from "./projection.ts";
import type { Balance, ProjectionReplayRequest } from "./projection.ts";

interface Credit extends Balance {
  resetAt: number;
  available: number;
  minutes: number;
}
interface Candidate {
  source: number;
  clone: boolean;
  rank: number;
  streams: number;
  rate: number;
  credits: Credit[];
}

const keyFor = (slot: Slot) => JSON.stringify(slot.models);
const candidates = (frame: Frame, count: number, template: number) => {
  const groups = new Map<string, Candidate[]>();
  const choices: Candidate[][] = [];
  const accounts: Candidate[] = [];
  for (let i = 0; i < count; i += 1) {
    const clone = i >= frame.slots.length;
    const source = clone ? template : i;
    const slot = frame.slots[source];
    if (!slot) {
      return;
    }
    const group = keyFor(slot);
    const row: Candidate = {
      source,
      clone,
      rank: clone ? i - count : 0,
      streams: 0,
      rate: 0,
      credits: slot.counters.map(() => ({
        resetAt: 0,
        remaining: 0,
        enrolled: 1,
        available: 0,
        minutes: 1,
      })),
    };
    const available = groups.get(group) ?? [];
    available.push(row);
    groups.set(group, available);
    if (!clone) {
      choices.push(available);
    }
    accounts.push(row);
  }
  return { accounts, choices };
};

const refresh = (step: Step, accounts: Candidate[], reserve: number) => {
  const { frame, at } = step;
  const { enrolled, values } = frame;
  for (const account of accounts) {
    const slot = frame.slots[account.source];
    if (!slot) {
      return false;
    }
    const [link] = slot.links;
    if (link === undefined) {
      return false;
    }
    if (!account.clone) {
      account.rank = valueAt(frame.order, link);
    }
    account.streams = account.clone ? 0 : valueAt(values, slot.offset + 1);
    account.rate = Number.POSITIVE_INFINITY;
    for (let i = 0; i < slot.counters.length; i += 1) {
      const w = slot.counters[i];
      const credit = account.credits[i];
      if (!w || !credit) {
        return false;
      }
      // Closing loads share the last poll. Earlier refills in that gap
      // have already restored credit, with outstanding holds still due.
      const next = valueAt(values, w.offset + 3);
      const reset = next <= at ? next + w.period : next;
      if (reset !== credit.resetAt) {
        const opening =
          credit.resetAt || account.clone
            ? limit
            : valueAt(values, w.offset + 1) +
              valueAt(step.debit, slot.start + i);
        credit.remaining = Math.max(0, opening - reserve);
        credit.enrolled = 1;
        credit.remainder = undefined;
        credit.resetAt = reset;
      }
      const held = account.clone ? 0 : valueAt(values, w.offset + 2);
      credit.available = scaledBalance(credit, enrolled) - held * enrolled;
      credit.minutes = Math.max(1, (reset - at) / 60_000);
      account.rate = Math.min(account.rate, credit.available / credit.minutes);
    }
  }
  return true;
};

const outranks = (row: Candidate, best: Candidate) =>
  row.rate > best.rate ||
  (row.rate === best.rate &&
    (row.streams < best.streams ||
      (row.streams === best.streams && row.rank < best.rank)));

// Mirror the quota selector on verified private counters. The common
// per-request estimate cancels in the ranking. Eligibility and debits
// use the measured amount in each counter, including an observed zero.
const choose = (
  step: Step,
  options: Candidate[],
  start: number,
  share: number
) => {
  let best: Candidate | undefined;
  for (const row of options) {
    if (
      !(row.rate > 0) ||
      (best && !outranks(row, best)) ||
      row.streams >= (step.frame.slots[row.source]?.maxStreams ?? 0)
    ) {
      continue;
    }
    if (
      row.credits.every(
        (credit, index) =>
          credit.available >= valueAt(step.debit, start + index) * share
      )
    ) {
      best = row;
    }
  }
  return best;
};

export const replayClaude = (
  steps: readonly Step[],
  trial: ProjectionReplayRequest,
  template: number
) => {
  const [first] = steps;
  const pool = first && candidates(first.frame, trial.accountCount, template);
  if (!pool) {
    return { at: null, blocked: "template" as const };
  }
  const reserve = reserveUnits(limit, trial.reserve);
  for (const step of steps) {
    const { frame, at, debit } = step;
    if (!refresh(step, pool.accounts, reserve)) {
      return { at };
    }
    for (let i = 0; i < frame.slots.length; i += 1) {
      const s = frame.slots[i];
      const options = pool.choices[i];
      if (!s || !options) {
        return { at };
      }
      let max = 0;
      for (let j = 0; j < s.counters.length; j += 1) {
        max = Math.max(max, valueAt(debit, s.start + j));
      }
      if (!max) {
        continue;
      }
      if (
        max * Math.min(frame.enrolled, trial.headcount) >
        (limit - reserve) * frame.enrolled
      ) {
        return { at, blocked: "indivisible" as const };
      }
      for (
        let members = trial.headcount;
        members > 0;
        members -= frame.enrolled
      ) {
        const share = Math.min(frame.enrolled, members);
        const selected = choose(step, options, s.start, share);
        if (!selected) {
          return {
            at,
            blocked: options.some((r) => r.source === template)
              ? undefined
              : ("template" as const),
          };
        }
        selected.rate = Number.POSITIVE_INFINITY;
        for (const [index, credit] of selected.credits.entries()) {
          const units = valueAt(debit, s.start + index) * share;
          credit.remaining -= units;
          credit.available -= units;
          selected.rate = Math.min(
            selected.rate,
            credit.available / credit.minutes
          );
        }
      }
    }
  }
  return null;
};
