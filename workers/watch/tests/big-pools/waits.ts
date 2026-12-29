// Accounts that wait after a refusal, and what the pool does about it.
import { start } from "../claude-data.ts";
import type { Config } from "./config.ts";
import { percentOf, showsOn } from "./figures.ts";
import { DAY, HOUR, MIN, WHOLE, costOf, item, needs, random } from "./model.ts";
import type { Limit, Request, Wait } from "./model.ts";
import type { Layout, Readings } from "./work.ts";

/** The waits of each account. Those behind empty limits are added later. */
export const drawWaits = (seed: number, cfg: Config, { limits }: Layout) => {
  const chance = random(seed * 7_368_787 + 5);
  const waits: Wait[][] = limits.map(() => []);
  const add = (a: number, from: number, long: number) => {
    item(waits, a).push({
      from: Math.floor(from),
      to: Math.floor(from + long),
    });
  };
  const who = () => Math.floor(chance() * cfg.accounts);
  const inDay = () =>
    start +
    Math.floor(chance() * cfg.weeks * 7) * DAY +
    8 * HOUR +
    chance() * 9 * HOUR;
  const some = (most: number, each: () => void) => {
    for (let n = 1 + Math.floor(chance() * most); n > 0; n -= 1) {
      each();
    }
  };
  // For 10 to 40 minutes, up to half of the accounts refuse again and again.
  // Without a time from the provider a wait lasts 60 seconds.
  const rush = () => {
    const from = inDay();
    const long = (10 + 30 * chance()) * MIN;
    const hit = [...limits.keys()]
      .slice(0, cfg.accounts)
      .filter(() => chance() < 0.5);
    for (const a of hit) {
      let at = from + chance() * 5 * MIN;
      while (at < from + long) {
        const wait = chance() < 0.6 ? MIN : (1 + 4 * chance()) * MIN;
        add(a, at, wait);
        at += wait;
        at += (1 + 6 * chance()) * MIN;
      }
    }
  };
  if (cfg.kind === "single") {
    some(10, () => {
      add(who(), inDay(), MIN);
    });
  } else if (cfg.kind === "busy") {
    some(5, rush);
  } else if (cfg.kind === "long") {
    some(3, () => {
      add(who(), inDay(), (1 + 4 * chance()) * HOUR);
    });
  }
  const sorted = waits.map((list) => list.toSorted((x, y) => x.from - y.from));
  return {
    add: (a: number, from: number, long: number) => {
      item(sorted, a).push({
        from: Math.floor(from),
        to: Math.floor(from + long),
      });
    },
    /** Whether an account waits at a time. */
    rests: (a: number, at: number) =>
      sorted[a]?.some((w) => w.from <= at && at < w.to) ?? false,
    waits: sorted,
  };
};
export type Waits = ReturnType<typeof drawWaits>;

/** The others serve what a waiting account would have. Returns how many requests
 * nobody serves, since all of them wait. */
export const passOn = (
  { accounts }: Config,
  requests: readonly Request[],
  { rests }: Waits
) => {
  let nobody = 0;
  for (const r of requests) {
    if (r.account >= accounts || !rests(r.account, r.at)) {
      continue;
    }
    let a = r.account;
    for (let k = 1; k <= accounts && rests(a, r.at); k += 1) {
      a = (r.account + k) % accounts;
    }
    if (rests(a, r.at)) {
      r.gone = true;
      r.refused = true;
      nobody += 1;
    } else {
      r.account = a;
    }
  }
  return nobody;
};

interface Live {
  readonly limits: readonly Limit[];
  /** What the pool believes is left of each limit. */
  readonly shown: number[];
  /** What requests booked that ended since the last answer. */
  booked: number;
  readonly reads: readonly number[];
  next: number;
  until: number;
}

const refresh = (cfg: Config, live: Live, at: number) => {
  const { limits, reads, shown } = live;
  while ((reads[live.next] ?? Infinity) <= at) {
    const seen = item(reads, live.next);
    for (const [k, x] of limits.entries()) {
      x.pass(seen);
      shown[k] = WHOLE - percentOf(cfg, x.used);
    }
    live.next += 1;
    live.booked = 0;
  }
  for (const [k, x] of limits.entries()) {
    x.pass(at);
    if (cfg.figures === "answers" && x.used === 0) {
      shown[k] = WHOLE;
    }
  }
};

const usable = ({ booked, limits, shown, until }: Live, r: Request) =>
  until <= r.at &&
  limits.every((x, k) => item(shown, k) - booked > 0 || !needs(r, x.spec));

const rateOf = ({ limits, shown }: Live, r: Request) =>
  Math.min(
    ...limits.map((x, k) => {
      const end = x.end ?? r.at + x.spec.length;
      return needs(r, x.spec)
        ? item(shown, k) / Math.max(1, (end - r.at) / MIN)
        : Infinity;
    })
  );

const mostLeft = (all: readonly Live[], r: Request, but = -1) =>
  [...all.entries()]
    .filter(([a, live]) => a !== but && usable(live, r))
    .toSorted(([, x], [, y]) => rateOf(y, r) - rateOf(x, r))[0]?.[0];

// The account that takes a request, after at most one refusal.
const serverOf = (
  cfg: Config,
  all: readonly Live[],
  r: Request,
  add: Waits["add"]
) => {
  // Conversations stay on their account, or every request goes where most is
  // left.
  let a =
    cfg.kind === "empty" && usable(item(all, r.account), r)
      ? r.account
      : mostLeft(all, r);
  let server: number | undefined;
  for (
    let tries = 0;
    tries < 2 && a !== undefined && server === undefined;
    tries += 1
  ) {
    const live = item(all, a);
    const ends: number[] = [];
    for (const [k, x] of live.limits.entries()) {
      if (needs(r, x.spec) && x.used >= WHOLE) {
        ends.push(x.end ?? r.at + MIN);
        if (cfg.figures === "answers") {
          live.shown[k] = 0;
        }
      }
    }
    if (ends.length === 0) {
      server = a;
    } else {
      live.until = Math.max(...ends);
      add(a, r.at, live.until - r.at);
      a = mostLeft(all, r, a);
    }
  }
  return server;
};

// Whether the account had anything left for the request.
const serve = (cfg: Config, live: Live, r: Request) => {
  const { limits, shown } = live;
  // The last request only takes what was left of a limit.
  const fits = Math.min(
    1,
    ...limits
      .filter((x) => costOf(r, x.spec) > 0)
      .map((x) => (WHOLE - x.used) / costOf(r, x.spec))
  );
  if (fits <= 0) {
    return false;
  }
  if (cfg.figures === "answers") {
    // Its answer covers what was booked before it.
    live.booked = 0;
  }
  live.booked += cfg.booked;
  r.five *= fits;
  r.seven *= fits;
  r.own *= fits;
  for (const [k, x] of limits.entries()) {
    if (cfg.figures === "answers" && showsOn(r, x.spec)) {
      shown[k] = WHOLE - percentOf(cfg, x.used);
    }
    x.spend(r.at, costOf(r, x.spec));
    if (x.used > 9999.99) {
      x.used = WHOLE;
    }
  }
  return true;
};

/** Limits that really run empty: the provider lets a request run into one and
 * refuses the next. The pool leaves an account alone once it reads 0. */
export const runEmpty = (
  cfg: Config,
  { limits }: Layout,
  requests: readonly Request[],
  { answers, pages }: Readings,
  { add }: Waits
) => {
  const all = limits.slice(0, cfg.accounts).map((own, a): Live => ({
    limits: own.map((x) => x.copy()),
    booked: 0,
    next: 0,
    reads: item(cfg.figures === "answers" ? pages : answers, a),
    shown: own.map(() => WHOLE),
    until: 0,
  }));
  let nobody = 0;
  for (const r of requests) {
    if (r.account >= cfg.accounts || r.gone) {
      continue;
    }
    for (const live of all) {
      refresh(cfg, live, r.at);
    }
    const a = serverOf(cfg, all, r, add);
    if (a === undefined) {
      r.gone = true;
      r.refused = true;
      nobody += 1;
      continue;
    }
    if (serve(cfg, item(all, a), r)) {
      r.account = a;
    } else {
      r.gone = true;
    }
  }
  return nobody;
};
