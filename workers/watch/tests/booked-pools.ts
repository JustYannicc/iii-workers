// Made-up pools whose requests are booked. A request ends, its booking counts
// until the next answer of the provider covers it, and the provider reports
// whole percents.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { spendable } from "pool-routing";
import type { Charge, Route, Window } from "pool-routing";
import { vi } from "vitest";

import { openCapture } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { decodeCapture, encodeCapture } from "../src/capture-layout.ts";
import { limit, session, week } from "../src/claude-inventory.ts";
import { capture, initialize, readings } from "../src/collector.ts";
import { ranks } from "../src/reading-order.ts";
import type { Reading } from "../src/readings.ts";
import { minute, start } from "./claude-data.ts";

export interface BookedPool {
  readonly provider: "claude" | "codex";
  readonly accounts: number;
  readonly weeks: number;
  /** What a request books on each limit. Zero leaves the provider alone. */
  readonly booked: number;
  /** What a request really takes from five hours, in basis points. */
  readonly real: number;
  /** Requests that end on an account in a minute of the working day. */
  readonly busy: number;
  /** Every midnight the gateway starts anew. It books this until it has seen 50
   * answers on an account. */
  readonly untilLearned?: number;
  /** Requests that still run at each capture of the working day, or while `load`
   * is at least half of `busy`. */
  readonly running?: number;
  readonly seed?: number;
  /** How old an answer is in its capture, at least and at most. */
  readonly ages?: readonly [number, number];
  /** The plan has no five-hour limit. */
  readonly weekOnly?: true;
  /** The local time at which a week ends, after Monday midnight. */
  readonly weekEnds?: number;
  /** How long after a full hour the joined five hours of Codex end. Given for
   * Claude, its first five hours end so long after the first minute. */
  readonly sessionEnds?: number;
  /** How much later than that they end for each account. */
  readonly sessionEndsLater?: (account: number) => number;
  /** Joined periods of Codex follow each other whatever happens, as they do
   * unless this is false. Then an unused limit is dated one whole period ahead
   * of each answer, and its clock starts with the first use. */
  readonly joined?: boolean;
  /** How many models share the limits of an account. */
  readonly models?: number;
  /** How late an answer dates the end of a period. */
  readonly late?: (end: number, answered: number) => number;
  /** No request ends this close to a refill of joined periods. */
  readonly pause?: number;
  /** Requests that end on an account in the minute from this time, at most four
   * times `busy`. Without it, the working day decides. */
  readonly load?: (at: number, account: number) => number;
  /** What an account had used of its week before the first minute. */
  readonly weekUsed?: (account: number) => number;
  /** The same of the week that only Fable has. Its accounts offer Fable too.
   * Only for `capturedPool`. */
  readonly fableUsed?: (account: number) => number;
  /** Use of an account outside the pool, in basis points of its five hours. It
   * shows at once, since only the provider's next answer about it says so. */
  readonly outside?: readonly {
    readonly at: number;
    readonly account: number;
    readonly points: number;
  }[];
  /** Whether an account is signed out at this time. */
  readonly signedOut?: (at: number, account: number) => boolean;
  /** Whether the provider gives no usable answer for an account at this time.
   * The proxy then dates the account by the attempt. Only for `capturedPool`. */
  readonly failing?: (at: number, account: number) => boolean;
  /** Whether the credential of an account is being renewed at this time. Only for
   * `capturedPool`. */
  readonly renewing?: (at: number, account: number) => boolean;
  /** Whether an account waits after a refusal. The next one that doesn't serves
   * its requests, and if all of them wait nobody does. */
  readonly waits?: (at: number, account: number) => boolean;
  /** Whether an account gets requests at all. Without it, unless it waits. */
  readonly serves?: (at: number, account: number) => boolean;
}

const random = (from: number) => {
  let state = from;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) % 2_147_483_648;
    return Math.abs(state) / 2_147_483_648;
  };
};

const hour = 60 * minute;
const byDay = (at: number) => {
  const now = Math.floor(((at - start) / hour) % 24);
  return now >= 8 && now < 18;
};

interface Turn {
  readonly at: number;
  readonly account: number;
  readonly booked: number;
}

const nearRefill = (
  { pause = 0, sessionEnds = 0, weekEnds = 0 }: BookedPool,
  at: number
) =>
  (
    [
      [sessionEnds, session],
      [weekEnds, week],
      [0, week],
    ] as const
  ).some(([ends, period]) => {
    const past = (((at - start - ends) % period) + period) % period;
    return Math.min(past, period - past) < pause;
  });

const servedBy = (
  { accounts, serves, waits }: BookedPool,
  turn: Omit<Turn, "booked">
) => {
  for (let i = 0; i < accounts; i += 1) {
    const account = (turn.account + i) % accounts;
    if (
      waits?.(turn.at, account) !== true &&
      serves?.(turn.at, account) !== false
    ) {
      return [{ ...turn, account }];
    }
  }
  return [];
};

const turnsOf = (pool: BookedPool, count: number) => {
  const {
    accounts,
    booked,
    busy,
    load,
    seed = 1,
    untilLearned = booked,
  } = pool;
  const draw = random(seed * 7919);
  const turns: Omit<Turn, "booked">[] = [];
  for (let i = 0; i < count; i += 1) {
    const from = start + i * minute;
    const usual = byDay(from) ? busy : busy / 20;
    for (let account = 0; account < accounts; account += 1) {
      const mean = load?.(from, account) ?? usual;
      // As many as this many equal chances give.
      for (let n = 0; n < 4 * Math.ceil(busy); n += 1) {
        const [chance, second] = [draw(), draw()];
        if (chance < mean / (4 * Math.ceil(busy))) {
          turns.push({ account, at: from + Math.floor(second * minute) });
        }
      }
    }
  }
  const answers = new Map<string, number>();
  return turns
    .filter((turn) => !nearRefill(pool, turn.at))
    .flatMap((turn) => servedBy(pool, turn))
    .toSorted((a, b) => a.at - b.at)
    .map((turn): Turn => {
      const key = `${turn.account} ${Math.floor((turn.at - start) / (24 * hour))}`;
      const before = answers.get(key) ?? 0;
      answers.set(key, before + 1);
      return { ...turn, booked: before < 50 ? untilLearned : booked };
    });
};

// The provider reports whole percents.
const left = (used: number) =>
  limit - Math.min(limit, Math.round(used / 100) * 100);

// Codex dates in whole seconds.
const second = (at: number) => Math.floor(at / 1000) * 1000;

/** Where the periods of one limit begin. */
const makeClock = (length: number, byUse: boolean, first?: number) => {
  let opened = first;
  return {
    end: () => (opened === undefined ? null : opened + length),
    /** Whether the last period is over by now. */
    pass: (at: number) => {
      if (opened === undefined || at < opened + length) {
        return false;
      }
      opened = byUse
        ? undefined
        : opened + length * Math.floor((at - opened) / length);
      return true;
    },
    use: (at: number) => {
      opened ??= at;
    },
  };
};

/** The provider's side of one account. */
const makeAccount = (pool: BookedPool, index: number) => {
  const name = `slot-${index}`;
  const { provider, real, sessionEnds, weekEnds = 0 } = pool;
  const codex = provider === "codex";
  const [short, long] = codex
    ? ["primary", "secondary"]
    : ["five_hour", "seven_day"];
  const moves = codex && pool.joined === false;
  const ends = (sessionEnds ?? 0) + (pool.sessionEndsLater?.(index) ?? 0);
  const ended = codex ? !moves : sessionEnds !== undefined;
  const five = makeClock(
    session,
    !codex || moves,
    ended ? start - session + ends : undefined
  );
  const seven = makeClock(
    week,
    moves,
    moves ? undefined : start - week + weekEnds
  );
  let spent = 0;
  let weekly = pool.weekUsed?.(index) ?? 0;
  const fable = pool.fableUsed?.(index);
  const pass = (at: number) => {
    spent = five.pass(at) ? 0 : spent;
    weekly = seven.pass(at) ? 0 : weekly;
  };
  // An unused limit of Codex gets another date with every answer.
  const dated = (end: number | null, at: number, length: number) => {
    const date = end === null && moves ? second(at) + length : end;
    return date === null ? null : date + (pool.late?.(date, at) ?? 0);
  };
  return {
    name,
    buckets: [
      ...(pool.weekOnly ? [] : [`${name}-${short}`]),
      `${name}-${long}`,
      ...(fable === undefined ? [] : [`${name}-seven_day_fable`]),
    ],
    spend(at: number, points = real) {
      pass(at);
      const from = moves ? second(at) : at;
      five.use(from);
      seven.use(from);
      spent += points;
      weekly += points / 8;
    },
    read(at: number): readonly Window[] {
      pass(at);
      const common = {
        cadence: "fixed",
        kind: "quota",
        limit,
        observedAt: at,
        shared: false,
        unit: "basis_points",
      } as const;
      const own = {
        ...common,
        bucket: `${name}-${long}`,
        periodMs: week,
        remaining: left(weekly),
        resetAt: dated(seven.end(), at, week),
      };
      const weeks =
        fable === undefined
          ? [own]
          : [
              own,
              {
                ...own,
                bucket: `${name}-seven_day_fable`,
                remaining: left(fable),
              },
            ];
      return pool.weekOnly
        ? weeks
        : [
            {
              ...common,
              bucket: `${name}-${short}`,
              periodMs: session,
              remaining: left(spent),
              resetAt: dated(five.end(), at, session),
            },
            ...weeks,
          ];
    },
  };
};

const modelsOf = ({ fableUsed, models = 1, provider }: BookedPool) => [
  ...(fableUsed ? ["claude-fable-5-2"] : []),
  ...(provider === "claude"
    ? ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"]
    : ["gpt-5", "gpt-5-codex", "gpt-5-mini"]
  ).slice(0, models),
];

const chargesFor = (
  { provider }: BookedPool,
  buckets: readonly string[],
  settledAt: number | null,
  amount: number
) =>
  buckets.map((bucket): Charge => ({
    amount,
    bucket,
    metered: false,
    provider,
    resetAt: 0,
    settledAt,
    unit: "basis_points",
  }));

/** Lets the use outside the pool show up to a time. */
const outsideOf = (
  { outside = [] }: BookedPool,
  accounts: readonly ReturnType<typeof makeAccount>[]
) => {
  const uses = outside.toSorted((a, b) => a.at - b.at);
  let shown = 0;
  return (through: number) => {
    for (; (uses[shown]?.at ?? Infinity) < through; shown += 1) {
      const use = uses[shown];
      if (use) {
        accounts[use.account]?.spend(use.at, use.points);
      }
    }
  };
};

/** What the gateway hands to each capture, to be asked for in their order. */
const minutesOf = (pool: BookedPool) => {
  const {
    ages = [26_000, 58_000],
    booked,
    busy,
    load,
    provider,
    running = 0,
  } = pool;
  const [least, most] = ages;
  const draw = random(4711 + (pool.seed ?? 1));
  const count = (pool.weeks * week) / minute + 31;
  const turns = turnsOf(pool, count);
  const accounts = Array.from({ length: pool.accounts }, (_, i) =>
    makeAccount(pool, i)
  );
  let covered = 0;
  let last = 0;
  const showOutside = outsideOf(pool, accounts);
  const minuteAt = (index: number) => {
    const at = start + (index - 1) * minute + 1000;
    // A later capture never holds an older answer.
    const seen = Math.max(
      last,
      at - least - Math.floor(draw() * (most - least))
    );
    last = seen;
    const first = turns.findIndex((turn, i) => i >= covered && turn.at >= seen);
    const next = first === -1 ? turns.length : first;
    for (const turn of turns.slice(covered, next)) {
      accounts[turn.account]?.spend(turn.at);
    }
    covered = next;
    showOutside(seen);
    const ended = turns
      .slice(next, next + 2000)
      .filter((turn) => turn.at <= at);
    const works =
      load === undefined
        ? byDay(at)
        : accounts.some((_, account) => load(at, account) >= busy / 2);
    const streams = booked > 0 && works ? running : 0;
    const charges = [
      ...ended.flatMap((turn) =>
        chargesFor(
          pool,
          accounts[turn.account]?.buckets ?? [],
          turn.at,
          turn.booked
        )
      ),
      ...accounts.flatMap(({ buckets }) =>
        chargesFor(pool, buckets, null, streams * booked)
      ),
    ].filter((charge) => charge.amount > 0);
    const routes = accounts.flatMap((account) => {
      const windows = account.read(seen);
      return modelsOf(pool).map((model): Route => ({
        account: account.name,
        aliases: [],
        billing: "quota",
        connected: true,
        healthy: true,
        maxStreams: 8,
        model,
        observedAt: seen,
        provider,
        restriction: null,
        windows,
      }));
    });
    return { at, charges, routes, seen, streams };
  };
  return { count, minuteAt };
};

// A limit that ended since the answer leaves no balance.
const current = (route: Route, at: number) =>
  route.windows.every((w) => w.resetAt === null || w.resetAt > at);

/** What the proxy says of an account beside its balances. */
const statusOf = (
  { failing, renewing, signedOut }: BookedPool,
  at: number,
  seen: number,
  account: number
) => {
  if (signedOut?.(at, account) === true) {
    return { status: "disconnected" };
  }
  if (renewing?.(at, account) === true) {
    return {
      status: "unavailable",
      unavailableReason: "writer_unconfirmed" as const,
    };
  }
  return {
    status: failing?.(seen, account) === true ? "unknown_quota" : "connected",
  };
};

// All models of an account share its limits and its state.
const slotsOf = <T extends { readonly account: string }>(
  routes: readonly T[]
) => [...new Map(routes.map((route) => [route.account, route])).values()];

/** The first minutes of the pool, stored by the real capture. */
export const capturedPool = async (pool: BookedPool, first = Infinity) => {
  const folder = await mkdtemp(path.join(tmpdir(), "watch-booked-"));
  const file = path.join(folder, "alias");
  await writeFile(file, randomBytes(32), { mode: 0o600 });
  vi.stubEnv("POOL_NAME", "example");
  vi.stubEnv("POOL_WATCH_ALIAS_FILE", file);
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  try {
    return await Effect.runPromise(
      Effect.gen(function* record() {
        yield* initialize;
        const { count, minuteAt } = minutesOf(pool);
        let through = start;
        for (let i = 0; i < Math.min(count, first); i += 1) {
          const { at, charges, routes, seen, streams } = minuteAt(i);
          through = at;
          yield* TestClock.setTime(at);
          yield* capture(
            routes,
            {
              charges,
              streams: slotsOf(routes).map(({ account, provider }, index) => ({
                account,
                count: streams,
                provider,
                retryAt: pool.waits?.(at, index) === true ? at + minute : 0,
              })),
            },
            slotsOf(routes).map(({ account, provider }, index) => ({
              account,
              observedAt: seen,
              provider,
              ...statusOf(pool, at, seen, index),
            })),
            "regular",
            undefined,
            seen,
            current
          );
        }
        return yield* readings(0, through);
      }).pipe(Effect.provide(Layer.merge(live, TestClock.layer())))
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(folder, { force: true, recursive: true });
  }
};

const storedAs = (
  provider: string,
  window: Window,
  settled: readonly Charge[],
  charges: readonly Charge[]
) => {
  const remaining = spendable(provider, window, {
    charges: settled,
    streams: [],
  });
  const free = spendable(provider, window, { charges, streams: [] });
  return { remaining, reserved: remaining - free };
};

/** The whole pool with the arithmetic of a capture and without a database. */
export const bookedPool = (pool: BookedPool): readonly Reading[] => {
  const cache: LayoutCache = new Map();
  const layouts = new Map<string, ReturnType<typeof decodeCapture>>();
  const history: Reading[] = [];
  const { count, minuteAt } = minutesOf(pool);
  for (let i = 0; i < count; i += 1) {
    const { at, charges, routes, seen, streams } = minuteAt(i);
    const settled = charges.filter((charge) => charge.settledAt !== null);
    const slots = [...new Set(routes.map((route) => route.account))];
    const waiting = new Set(
      slots.filter((_, a) => pool.waits?.(at, a) === true)
    );
    const rows = routes.map((route) => {
      const read = current(route, at);
      const { account, billing, maxStreams, model, provider } = route;
      return {
        account,
        billing,
        connected: true,
        healthy: read && !waiting.has(account),
        maxStreams,
        model,
        observedAt: seen,
        provider,
        streams,
        ...(!read && { unavailable: true as const }),
        windows: read
          ? route.windows.map(
              ({ cadence: _cadence, timeZone: _zone, ...w }) => ({
                ...w,
                // The capture stores no name that tells the limit.
                bucket: Buffer.from(w.bucket).toString("hex"),
                cadence: "fixed" as const,
                ...(provider === "claude" && {
                  claudeWindow:
                    w.periodMs === session
                      ? ("five_hour" as const)
                      : ("seven_day" as const),
                }),
                ...storedAs(provider, w, settled, charges),
              })
            )
          : [],
      };
    });
    const key = rows.map((r) => `${r.windows.length}${r.healthy}`).join(" ");
    const raw =
      layouts.get(key) ??
      decodeCapture(encodeCapture({ at, regular: true, routes: rows }));
    layouts.set(key, raw);
    if (!("v" in raw)) {
      throw new Error("Not a compact capture");
    }
    // A capture stores an account's models once.
    const stored = slotsOf(rows);
    const stamps = stored.flatMap((r) => [r, ...r.windows]);
    history.push(
      openCapture(
        {
          ...raw,
          at,
          routes: stamps.map(({ observedAt }) => ({ observedAt })),
          values: stored.flatMap((r) => [
            r.streams,
            ...r.windows.flatMap((w) => [
              w.remaining,
              w.reserved,
              w.resetAt ?? -1,
            ]),
          ]),
        },
        ranks(rows),
        cache
      )
    );
  }
  return history;
};
