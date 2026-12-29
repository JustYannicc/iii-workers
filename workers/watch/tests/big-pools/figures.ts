// What the provider's figures show of the true use, minute by minute.
import { start } from "../claude-data.ts";
import type { Config } from "./config.ts";
import { MIN, WHOLE, costOf, item, needs } from "./model.ts";
import type { Limit, Load, Request, Row, Spec, Stored, Wait } from "./model.ts";
import type { Layout, Readings } from "./work.ts";

const roundings = { down: Math.floor, nearest: Math.round, up: Math.ceil };
const sees = Number(process.env.SEES ?? 1);
/** The provider answers in whole percents. `SEES` hides some of the use. */
export const percentOf = ({ rounds }: Config, used: number) =>
  used >= 9999.99
    ? WHOLE
    : Math.min(WHOLE, 100 * roundings[rounds]((used * sees) / 100));

/** An answer names the five hours, the common week, and Fable's week if Fable
 * gave it. For the other weeks nobody has seen a header. */
export const showsOn = (r: Load, s: Spec) =>
  s.family === undefined || (s.family === "fable" && r.family === "fable");

// A date within five seconds of a whole minute is that minute, as in the proxy.
const even = (at: number) => {
  const whole = Math.round(at / MIN) * MIN;
  return Math.abs(at - whole) <= 5000 ? whole : at;
};

const tooMuch = (limits: readonly Limit[], r: Request) =>
  limits.some((x) => x.used + costOf(r, x.spec) > WHOLE + 0.01);
const endsOf = (limits: readonly Limit[], r: Request) =>
  limits.map((x) => (needs(r, x.spec) ? (x.end ?? Infinity) : Infinity));

type Span = readonly [number, number];
const rowOf = (
  at: number,
  seen: number,
  away: Span | undefined,
  windows: Row["windows"]
): Row => {
  if (away && seen >= away[0] && seen < away[1]) {
    return { kind: "away", seen, windows: [] };
  }
  const ended = windows.some((w) => w.resetAt !== null && w.resetAt <= at);
  return { kind: ended ? "dropped" : "ok", seen, windows };
};

interface Account {
  readonly answers: readonly number[];
  readonly ats: readonly number[];
  readonly away: Span | undefined;
  readonly cfg: Config;
  readonly limits: readonly Limit[];
  readonly moves: readonly (readonly number[])[];
  readonly pages: readonly number[];
  readonly requests: readonly Request[];
  readonly waits: readonly Wait[];
}

// The balances with which the weeks that count begin.
const openingOf = (limits: readonly Limit[]) => {
  let opening: readonly Limit[] | undefined;
  return () => {
    opening ??= limits.map((x) => {
      x.pass(start);
      return x.copy();
    });
    return opening;
  };
};

/** The page answers for every minute. */
const byMinute = (own: Account): Stored => {
  const { answers, ats, away, cfg, limits, moves, requests } = own;
  const open = openingOf(limits);
  let next = 0;
  const spendTo = (at: number) => {
    for (; (requests[next]?.at ?? Infinity) <= at; next += 1) {
      const r = item(requests, next);
      if (r.at >= start) {
        open();
      }
      for (const x of limits) {
        x.pass(r.at);
      }
      if (tooMuch(limits, r)) {
        r.gone = true;
        continue;
      }
      for (const x of limits) {
        x.spend(r.at, costOf(r, x.spec));
      }
      r.ends = endsOf(limits, r);
    }
  };
  const rows = ats.map((at, i) => {
    const seen = item(answers, i);
    spendTo(seen);
    if (seen >= start) {
      open();
    }
    for (const x of limits) {
      x.pass(seen);
    }
    const windows = limits.map((x, k) => ({
      left: WHOLE - percentOf(cfg, x.used),
      resetAt:
        x.end === undefined || (cfg.hidden && x.used === 0)
          ? null
          : even(x.end + item(item(moves, i), k)),
    }));
    return rowOf(at, seen, away, windows);
  });
  return { opening: open(), rows };
};

type Event =
  | { readonly at: number; readonly what: "hear"; readonly r: Request }
  | { readonly at: number; readonly what: "spend"; readonly r: Request }
  | { readonly at: number; readonly what: "page" | "refused" };

/** What the proxy knows of one limit. */
class Figure {
  readonly limit: Limit;
  left = WHOLE;
  end: number | undefined;
  // What was used since the last figure of the period.
  private unseen: { readonly k: number; readonly r: Request }[] = [];

  constructor(limit: Limit) {
    this.limit = limit;
  }

  // After its end a limit is whole and has no date.
  roll(at: number) {
    if (this.end !== undefined && this.end <= at) {
      this.left = WHOLE;
      this.end = undefined;
    }
    this.limit.pass(at);
  }

  // Within a period a figure only falls.
  take(cfg: Config, end: number | undefined) {
    const left = WHOLE - percentOf(cfg, this.limit.used);
    if (this.end === undefined || end === undefined || this.end === end) {
      this.left = Math.min(this.left, left);
      this.end ??= end;
    } else {
      this.left = left;
      this.end = end;
    }
    for (const { k, r } of this.unseen) {
      if (r.ends[k] === this.limit.end) {
        r.shown[k] = true;
      }
    }
    this.unseen = [];
  }

  hide(k: number, r: Request) {
    this.unseen = this.unseen.filter((o) => o.r.ends[k] === this.limit.end);
    this.unseen.push({ k, r });
  }
}

const spendOn = (figures: readonly Figure[], at: number, r: Request) => {
  const limits = figures.map((f) => f.limit);
  if (tooMuch(limits, r)) {
    r.gone = true;
    return;
  }
  for (const x of limits) {
    x.spend(at, costOf(r, x.spec), r.from);
  }
  r.ends = endsOf(limits, r);
  r.shown = limits.map((x) => !needs(r, x.spec));
  for (const [k, f] of figures.entries()) {
    if (needs(r, f.limit.spec)) {
      f.hide(k, r);
    }
  }
};

const happen = (cfg: Config, figures: readonly Figure[], event: Event) => {
  if (event.what === "spend") {
    spendOn(figures, event.at, event.r);
    return;
  }
  const asked = event.what === "hear" ? event.r : undefined;
  for (const f of figures) {
    const { limit } = f;
    if (event.what === "page") {
      f.take(cfg, cfg.hidden && limit.used === 0 ? undefined : limit.end);
    } else if (event.what === "refused") {
      if (limit.spec.family === undefined || limit.used >= WHOLE) {
        f.take(cfg, limit.end);
      }
    } else if (asked && showsOn(asked, limit.spec)) {
      // The five hours begin with the request, and its answer, which is from
      // before that request otherwise, already gives their end.
      limit.begin(event.at);
      f.take(cfg, limit.end);
    }
  }
};

/** The proxy knows a limit from the answers to requests, and from the page twice
 * an hour. */
const byAnswers = (own: Account): Stored => {
  const { answers, ats, away, cfg, limits, pages, requests, waits } = own;
  const open = openingOf(limits);
  const figures = limits.map((x) => new Figure(x));
  const events = [
    ...requests.flatMap((r): Event[] => [
      { at: r.from, r, what: "hear" },
      { at: r.at, r, what: "spend" },
    ]),
    ...pages.map((at): Event => ({ at, what: "page" })),
    ...waits.map((w): Event => ({ at: w.from, what: "refused" })),
  ].toSorted((x, y) => x.at - y.at);
  const rollTo = (at: number) => {
    if (at >= start) {
      open();
    }
    for (const f of figures) {
      f.roll(at);
    }
  };
  let next = 0;
  const rows = ats.map((at, i) => {
    const seen = item(answers, i);
    for (; (events[next]?.at ?? Infinity) <= seen; next += 1) {
      const event = item(events, next);
      rollTo(event.at);
      happen(cfg, figures, event);
    }
    rollTo(seen);
    const windows = figures.map((f) => ({
      left: f.left,
      resetAt: f.end ?? null,
    }));
    return rowOf(at, seen, away, windows);
  });
  return { opening: open(), rows };
};

const around = [-4, -3, -2, -1, 0, 1, 2, 3, 4];

/** What Claude does with the requests, and what each capture stores of it. */
export const readAll = (
  cfg: Config,
  { limits }: Layout,
  requests: readonly Request[],
  { answers, ats, fails, moves, pages }: Readings,
  away: readonly (Span | undefined)[],
  waits: readonly (readonly Wait[])[]
) => {
  const mine = limits.map((): Request[] => []);
  for (const r of requests) {
    if (!r.gone) {
      item(mine, r.account).push(r);
    }
  }
  const read = cfg.figures === "answers" ? byAnswers : byMinute;
  const stored = limits.map((own, a) =>
    read({
      answers: item(answers, a),
      ats,
      away: away[a],
      cfg,
      limits: own.map((x) => x.copy()),
      moves: item(moves, a),
      pages: item(pages, a),
      requests: item(mine, a),
      waits: item(waits, a),
    })
  );
  // A failed read only where no other minute around lacks the account.
  for (const [a, { rows }] of stored.entries()) {
    for (const i of item(fails, a)) {
      if (around.every((d) => rows[i + d]?.kind === "ok")) {
        rows[i] = { kind: "failed", seen: item(rows, i).seen, windows: [] };
      }
    }
  }
  return stored;
};
