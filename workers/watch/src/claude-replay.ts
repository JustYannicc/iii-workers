import { limit, noReset, session, valueAt } from "./claude-inventory.ts";
import type { Slot } from "./claude-inventory.ts";
import type { Step } from "./claude-usage.ts";
import { reserveUnits, scaledBalance } from "./projection.ts";
import type { Balance, ProjectionReplayRequest } from "./projection.ts";

interface Credit extends Balance {
  readonly period: number;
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

// Ends of a week lie whole weeks apart, before a known one as after it.
const endAfter = (end: number, at: number, period: number) =>
  end + period * Math.ceil((at + 1 - end) / period);

/** Whether a limit of this length starts with its first use. The others end
 * at fixed times, used or not. */
export type StartsWithUse = (period: number) => boolean;
const onlySessions: StartsWithUse = (period) => period === session;

// The first end of each limit that any reading shows. A week for some models
// that never shows one ends with the account's common week. Every trial asks
// for the same four weeks of readings, so they are searched once.
const known = new WeakMap<readonly Step[], readonly (readonly number[])[]>();
const shownEnds = (steps: readonly Step[]) => {
  const before = known.get(steps);
  if (before) {
    return before;
  }
  const slots = steps[0]?.frame.slots ?? [];
  const ends = slots.map((slot) => slot.counters.map(() => noReset));
  for (const [i, own] of ends.entries()) {
    for (const { frame } of steps) {
      for (const [j, w] of frame.slots[i]?.counters.entries() ?? []) {
        if (own[j] === noReset) {
          own[j] = valueAt(frame.values, w.offset + 3);
        }
      }
      if (!own.includes(noReset)) {
        break;
      }
    }
    const counters = slots[i]?.counters ?? [];
    const common = own[counters.findIndex((w) => w.name === "seven_day")];
    for (const [j, w] of counters.entries()) {
      if (w.period > session && own[j] === noReset) {
        own[j] = common ?? noReset;
      }
    }
  }
  known.set(steps, ends);
  return ends;
};

// The plan opens with the balances of its first reading.
const openingCredit = (
  steps: readonly Step[],
  { at, debit, frame }: Step,
  {
    clone,
    source,
    counter,
  }: { clone: boolean; source: number; counter: number },
  reserve: number,
  startsWithUse: StartsWithUse
): Credit | undefined => {
  const slot = frame.slots[source];
  const w = slot?.counters[counter];
  if (!slot || !w) {
    return;
  }
  const { offset, period } = w;
  const opening = clone
    ? limit
    : valueAt(frame.values, offset + 1) + valueAt(debit, slot.start + counter);
  // A new account starts without a session, and an unused one has none. Any
  // other end that is missing here, a later reading tells.
  const unused = startsWithUse(period) && opening === limit;
  let resetAt = clone && unused ? noReset : valueAt(frame.values, offset + 3);
  if (resetAt === noReset && !unused) {
    resetAt = shownEnds(steps)[source]?.[counter] ?? noReset;
  }
  if (resetAt !== noReset && !startsWithUse(period)) {
    resetAt = endAfter(resetAt, at, period);
  }
  return {
    available: 0,
    enrolled: 1,
    minutes: 1,
    period,
    remaining: Math.max(0, opening - reserve),
    resetAt,
  };
};

// Five hours run from the first use, and the plan uses every account at other
// times than people did. So after the opening reading a session has a clock of
// the plan's own. Claude's week ends at a fixed time of the account, used or
// not:
// https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work
const refill = (
  credit: Credit,
  at: number,
  reserve: number,
  startsWithUse: StartsWithUse
) => {
  const { period, resetAt } = credit;
  if (resetAt !== noReset && resetAt <= at) {
    credit.remaining = limit - reserve;
    credit.enrolled = 1;
    credit.remainder = undefined;
    credit.resetAt = startsWithUse(period)
      ? noReset
      : endAfter(resetAt, at, period);
  }
};

const keyFor = (slot: Slot) => JSON.stringify(slot.models);
const candidates = (
  steps: readonly Step[],
  first: Step,
  { accountCount: count }: ProjectionReplayRequest,
  template: number,
  reserve: number,
  startsWithUse: StartsWithUse
) => {
  const { frame } = first;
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
      credits: slot.counters.flatMap(
        (_w, counter) =>
          openingCredit(
            steps,
            first,
            { clone, counter, source },
            reserve,
            startsWithUse
          ) ?? []
      ),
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

const refresh = (
  step: Step,
  accounts: Candidate[],
  reserve: number,
  startsWithUse: StartsWithUse
) => {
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
      refill(credit, at, reserve, startsWithUse);
      const reset = credit.resetAt;
      const held = account.clone ? 0 : valueAt(values, w.offset + 2);
      credit.available = scaledBalance(credit, enrolled) - held * enrolled;
      credit.minutes =
        reset === noReset
          ? Math.max(1, w.period / 60_000)
          : Math.max(1, (reset - at) / 60_000);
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

// Counters are sorted by name, so a session comes first, and it is the only
// one a peer can lack. Its cost on an account that has one cannot be read
// off an account without. Undefined keeps the work away from that account.
const sessionOffset = (source: Slot, row: Candidate) => {
  const skip = source.counters.length - row.credits.length;
  return skip < 0 ? undefined : source.start + skip;
};

// Like the quota selector, but on every verified counter. The selector leaves
// out another family's week, so this is usually the stricter one. The common
// per-request estimate cancels in the ranking. Eligibility and debits
// use the measured amount in each counter, including an observed zero.
const choose = (
  step: Step,
  options: Candidate[],
  source: Slot,
  share: number,
  ignoresWaits: boolean | undefined
) => {
  const { slots, waits } = step.frame;
  let best: Candidate | undefined;
  for (const row of options) {
    const start = sessionOffset(source, row);
    const own = slots[row.source];
    if (
      start === undefined ||
      // It took no new request then, only what still ran on it. An account added
      // to the pool waits for nobody.
      (ignoresWaits !== true &&
        waits?.[row.source] === true &&
        own !== source &&
        !row.clone) ||
      !(row.rate > 0) ||
      (best && !outranks(row, best)) ||
      row.streams >= (own?.maxStreams ?? 0)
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

const spend = (row: Candidate, step: Step, start: number, share: number) => {
  row.rate = Number.POSITIVE_INFINITY;
  for (const [index, credit] of row.credits.entries()) {
    const units = valueAt(step.debit, start + index) * share;
    // An estimate costs units, but nobody made that use, so it starts no clock.
    if (step.estimated !== true && units > 0 && credit.resetAt === noReset) {
      credit.resetAt = step.at + credit.period;
    }
    credit.remaining -= units;
    credit.available -= units;
    row.rate = Math.min(row.rate, credit.available / credit.minutes);
  }
};

// What an account used in one minute, and why it fits on none. Several requests
// can have made what only the five hours refuse.
const loadOf = (
  { debit, frame: { enrolled } }: Step,
  source: Slot,
  options: readonly Candidate[],
  headcount: number,
  most: number
) => {
  // A session does not make a load indivisible if a peer has none.
  const optional = options.some(
    (r) => r.credits.length < source.counters.length
  );
  let used = false;
  let max = 0;
  let weekly = 0;
  for (let j = 0; j < source.counters.length; j += 1) {
    const amount = valueAt(debit, source.start + j);
    used ||= amount > 0;
    if (j > 0 || !optional) {
      max = Math.max(max, amount);
    }
    if (source.counters[j]?.period !== session) {
      weekly = Math.max(weekly, amount);
    }
  }
  if (!used) {
    return "none";
  }
  const share = Math.min(enrolled, headcount);
  if (max * share <= most * enrolled) {
    return "fits";
  }
  return weekly * share > most * enrolled ? "indivisible" : "five_hours";
};

export const replayClaude = (
  steps: readonly Step[],
  trial: ProjectionReplayRequest,
  template: number,
  startsWithUse = onlySessions,
  ignoresWaits?: boolean
) => {
  const [first] = steps;
  const reserve = reserveUnits(limit, trial.reserve);
  const pool =
    first && candidates(steps, first, trial, template, reserve, startsWithUse);
  if (!pool) {
    return { at: null, blocked: "template" as const };
  }
  for (const step of steps) {
    const { frame, at } = step;
    if (!refresh(step, pool.accounts, reserve, startsWithUse)) {
      return { at };
    }
    for (let i = 0; i < frame.slots.length; i += 1) {
      const s = frame.slots[i];
      const options = pool.choices[i];
      if (!s || !options) {
        return { at };
      }
      const most = limit - reserve;
      const load = loadOf(step, s, options, trial.headcount, most);
      if (load === "none") {
        continue;
      }
      if (load !== "fits") {
        return { at, blocked: load } as const;
      }
      for (
        let members = trial.headcount;
        members > 0;
        members -= frame.enrolled
      ) {
        const share = Math.min(frame.enrolled, members);
        const selected = choose(step, options, s, share, ignoresWaits);
        const start = selected && sessionOffset(s, selected);
        if (!selected || start === undefined) {
          return {
            at,
            blocked: options.some(
              (r) => r.source === template && sessionOffset(s, r) !== undefined
            )
              ? undefined
              : ("template" as const),
          };
        }
        spend(selected, step, start, share);
      }
    }
  }
  return null;
};
