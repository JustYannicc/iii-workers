// How many accounts the true work of a pool needs, from the true requests and
// clocks. It shares no code with the plan.
import { start } from "../claude-data.ts";
import type { Pool } from "./make.ts";
import { FIVE, MIN, TEN, WEEK, WHOLE, costOf, item, needs } from "./model.ts";
import type { Load } from "./model.ts";

/** "rate" is the pool's own order: most room for the time that is left. */
export type Rule = "rate" | "fullest" | "free";
const percent = WHOLE / 100;
const promised = 80 * percent;
const most = 400;

const numberAt = (list: Float64Array, index: number) => {
  const value = list[index];
  if (value === undefined) {
    throw new RangeError("No such limit");
  }
  return value;
};

/** The accounts of a trial, with so much room in each limit. */
const trialOf = (
  { cfg, opening, rests, specs }: Pool,
  count: number,
  room: number,
  rule: Rule
) => {
  const n = specs.length;
  const left = new Float64Array(count * n);
  // -1 stands for a limit without a period.
  const end = new Float64Array(count * n);
  for (let i = 0; i < count; i += 1) {
    for (const [k, { length }] of specs.entries()) {
      const own = opening[i]?.[k];
      // The week of a further account ends when that of the first one does.
      const like = length === WEEK ? opening[0]?.[k] : undefined;
      left[i * n + k] = own ? Math.max(0, room - own.used) : room;
      end[i * n + k] = (own ?? like)?.end ?? -1;
    }
  }
  // When the last period of each limit ended: the next one begins no earlier.
  const before = new Float64Array(count * n);
  const cost = new Float64Array(n);
  const wants = specs.map(() => true);
  const renew = (at: number) => {
    for (let j = 0; j < count * n; j += 1) {
      const own = numberAt(end, j);
      if (own >= 0 && at >= own) {
        left[j] = room;
        before[j] = own;
        end[j] =
          item(specs, j % n).length === WEEK
            ? own + WEEK * (1 + Math.floor((at - own) / WEEK))
            : -1;
      }
    }
  };
  const roomFor = (j: number, k: number, at: number) => {
    const own = numberAt(left, j);
    if (rule === "free") {
      return own;
    }
    if (rule === "fullest") {
      return -own;
    }
    const until = numberAt(end, j);
    const time = until < 0 ? item(specs, k).length : until - at;
    return own / Math.max(1, time / MIN);
  };
  // How good an account is for a request, or nothing if it doesn't fit.
  const worth = (i: number, at: number) => {
    let value = Infinity;
    let empty = false;
    for (let k = 0; k < n; k += 1) {
      const j = i * n + k;
      if (numberAt(left, j) < numberAt(cost, k)) {
        return;
      }
      if (wants[k] === true) {
        value = Math.min(value, roomFor(j, k, at));
      } else {
        empty ||= numberAt(left, j) <= 0;
      }
    }
    // An account with another family's week used up is only a last resort.
    return empty ? value - 1e9 : value;
  };
  const best = (at: number) => {
    let found = -1;
    let score = -Infinity;
    for (let i = 0; i < count; i += 1) {
      if (i < cfg.accounts && rests(i, at)) {
        continue;
      }
      const value = worth(i, at);
      if (value !== undefined && value > score) {
        score = value;
        found = i;
      }
    }
    return found;
  };
  return {
    prepare(r: Load) {
      for (const [k, s] of specs.entries()) {
        cost[k] = costOf(r, s);
        wants[k] = needs(r, s);
      }
      renew(r.at);
    },
    /** Whether an account took the request. */
    serve(r: Load) {
      const i = best(r.at);
      if (i < 0) {
        return false;
      }
      for (const [k, { length }] of specs.entries()) {
        const j = i * n + k;
        const own = numberAt(cost, k);
        left[j] = numberAt(left, j) - own;
        if (length === FIVE && numberAt(end, j) < 0 && own > 0) {
          const mark = Math.floor(r.from / TEN) * TEN;
          end[j] = Math.max(mark, numberAt(before, j)) + FIVE;
        }
      }
      return true;
    },
  };
};

// What each account lost between two captures as one load, as the plan sees it.
const loadsOf = ({ requests }: Pool) => {
  const loads = new Map<string, Load>();
  for (const r of requests) {
    const at = start + 1000 + Math.ceil((r.at - start - 1000) / MIN) * MIN;
    const key = `${r.account} ${at} ${r.family}`;
    const own = loads.get(key) ?? {
      at,
      family: r.family,
      five: 0,
      from: at,
      own: 0,
      seven: 0,
    };
    own.five += r.five;
    own.seven += r.seven;
    own.own += r.own;
    loads.set(key, own);
  }
  return [...loads.values()].toSorted((x, y) => x.at - y.at);
};

/** What the true work needs for a team so many times as large. */
export const needOf = (pool: Pool, times: number) => {
  const { cfg, requests } = pool;
  // How many requests find no account. Stops at the first unless all count.
  const refused = (
    count: number,
    room: number,
    rule: Rule = "rate",
    list: readonly Load[] = requests,
    all = false
  ) => {
    const trial = trialOf(pool, count, room, rule);
    let without = 0;
    for (const r of list) {
      trial.prepare(r);
      for (let t = 0; t < times; t += 1) {
        if (!trial.serve(r)) {
          without += 1;
          if (!all) {
            return without;
          }
        }
      }
    }
    return without;
  };
  let heaviest = 0;
  for (let w = 0; w < cfg.weeks; w += 1) {
    let used = 0;
    for (const r of requests) {
      if (r.at >= start + w * WEEK && r.at < start + (w + 1) * WEEK) {
        used += r.seven;
      }
    }
    heaviest = Math.max(heaviest, used);
  }
  // The plan promises that the pool holds its heaviest calendar week as such, so
  // that is part of what is needed.
  const { accounts } = cfg;
  const week =
    accounts + Math.max(0, Math.ceil((heaviest * times) / promised - accounts));
  const fewest = (rule: Rule, list?: readonly Load[]) => {
    let n = week;
    while (n < most && refused(n, promised, rule, list) > 0) {
      n += 1;
    }
    return n;
  };
  return {
    asLoads: () => fewest("rate", loadsOf(pool)),
    /** The largest share that can stay free with today's accounts, or -1. */
    free(rule: Rule) {
      let share = Math.max(
        0,
        Math.floor(100 - (heaviest * times) / (accounts * 100))
      );
      while (share > 0) {
        if (refused(accounts, WHOLE - percent * share, rule) === 0) {
          return share;
        }
        share -= 1;
      }
      return refused(accounts, WHOLE, rule) === 0 ? 0 : -1;
    },
    /** How much of the promised fifth stays, or -1 if a request is refused. */
    kept(count: number) {
      if (refused(count, WHOLE) > 0) {
        return -1;
      }
      let share = 20;
      while (share > 0 && refused(count, WHOLE - percent * share) > 0) {
        share -= 1;
      }
      return share;
    },
    lost: (count: number) => refused(count, WHOLE, "rate", requests, true),
    need: (rule: Rule) => fewest(rule),
    week,
  };
};
