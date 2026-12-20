// A synthetic pool and a stand-in for watch::status that answers from it as v1 does.
//
// Ground truth: who drew how much on which provider in each 15-minute quarter. Teams of one, two,
// three and five members; one provider used by eight members, the other only by the team of two
// minus one, a slice under three. The stand-in publishes the live availability level, the account
// counts, the next reset and incidents from independent checks, and no exact capacity figure:
// `deficit`, `exhaustionAt`, `exactAt` and `unit` are always null; readings.ts says where a gated
// exact reading would fall, for the audit's controls.
import type {
  IncidentView,
  ProviderView,
  StatusView,
} from "../../src/team/panels-contract.ts";

export const QUARTER = 15 * 60_000;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** The fixed clock `t`: a quarter boundary. */
export const T = Date.UTC(2026, 11, 14, 12, 0);

/** Every clock the calls name for watch::status. */
export const CLOCKS = new Map([
  ["t", T],
  ["t+5m", T + 5 * 60_000],
  ["t+15m", T + QUARTER],
  ["t+1h", T + HOUR],
  ["t+1d", T + DAY],
  ["t:07", T + 7 * 60_000],
  ["t:07+15m", T + 22 * 60_000],
  ["t:07+1h", T + HOUR + 7 * 60_000],
]);

export const TEAMS = {
  t1: ["m1"],
  t2: ["m2", "m3"],
  t3: ["m4", "m5", "m6"],
  t5: ["m7", "m8", "m9", "m10", "m11"],
};

interface Provider {
  readonly limit: number;
  readonly firstReset: number;
  readonly period: number;
  readonly healthy: number;
  readonly paid: number;
  readonly users: readonly string[];
  readonly draw: readonly [number, number];
}

export const PROVIDERS = new Map<string, Provider>([
  [
    "claude",
    {
      draw: [20, 120],
      firstReset: T - 3 * HOUR,
      healthy: 4,
      limit: 40_000,
      paid: 5,
      period: 5 * HOUR,
      users: [...TEAMS.t3, ...TEAMS.t5],
    },
  ],
  [
    "codex",
    {
      draw: [5, 30],
      firstReset: T - HOUR,
      healthy: 1,
      limit: 10_000,
      paid: 2,
      period: 5 * HOUR,
      users: ["m1", "m2"],
    },
  ],
]);

export const START = T - DAY;
export const END = T + DAY + 2 * HOUR;

/** One member's draw on one provider in one quarter: the audit's variable. */
export const variable = (member: string, provider: string, quarter: number) =>
  `${member}|${provider}|${quarter}`;

/** Draws by variable; a member idle in a quarter has none. */
export type Pool = ReadonlyMap<string, number>;

const generator = (start: number) => {
  let seed = start;
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
};

export const quarters = (from: number, to: number) =>
  Array.from({ length: Math.max(0, (to - from) / QUARTER) }, (_, index) => {
    const at = from + index * QUARTER;
    return at;
  });

// The next day's claude period opens at 10:00; its second quarter has one member alone.
export const ALONE = T + DAY - 2 * HOUR + QUARTER;

export const basePool = (): Pool => {
  const random = generator(20_261_214);
  const draws = new Map<string, number>();
  for (const quarter of quarters(START, END)) {
    for (const [name, provider] of PROVIDERS) {
      const [low, high] = provider.draw;
      for (const [index, member] of provider.users.entries()) {
        // Three members of the busy provider are always active, the rest most of the time.
        const always = name === "claude" && (index + quarter / QUARTER) % 8 < 3;
        const active = always || random() < 0.7;
        const amount = low + Math.floor(random() * (high - low));
        if (active && !(name === "claude" && quarter === ALONE)) {
          draws.set(variable(member, name, quarter), amount);
        }
      }
    }
  }
  draws.set(variable("m1", "claude", ALONE), 400);
  return draws;
};

/** The same pool with one member's draw on one provider in one quarter set, or removed (0). */
export const withDraw = (
  pool: Pool,
  member: string,
  provider: string,
  quarter: number,
  amount: number
): Pool => {
  const next = new Map(pool);
  if (amount === 0) {
    next.delete(variable(member, provider, quarter));
  } else {
    next.set(variable(member, provider, quarter), amount);
  }
  return next;
};

/** The same pool without any of one member's draws on one provider. */
export const idle = (pool: Pool, member: string, provider: string): Pool =>
  new Map(
    [...pool].filter(([key]) => !key.startsWith(`${member}|${provider}|`))
  );

/** The same pool with one member's draws on one provider scaled. */
export const scaled = (
  pool: Pool,
  member: string,
  provider: string,
  factor: number
): Pool =>
  new Map(
    [...pool].map(([key, amount]) =>
      key.startsWith(`${member}|${provider}|`)
        ? [key, amount * factor]
        : [key, amount]
    )
  );

const MEMBERS = Object.values(TEAMS).flat();

export const activeIn = (pool: Pool, provider: string, quarter: number) =>
  MEMBERS.filter((member) => pool.has(variable(member, provider, quarter)));

const drawIn = (pool: Pool, provider: string, quarter: number) =>
  activeIn(pool, provider, quarter).reduce(
    (sum, member) => sum + (pool.get(variable(member, provider, quarter)) ?? 0),
    0
  );

export const certified = (pool: Pool, provider: string, quarter: number) =>
  activeIn(pool, provider, quarter).length >= 3;

export const periodOf = (provider: Provider, now: number) => {
  const start =
    provider.firstReset +
    Math.floor((now - provider.firstReset) / provider.period) * provider.period;
  return { end: start + provider.period, start };
};

/**
 * The remaining share of the limit at which the level changes: above `ok` it is ok, above `tight`
 * tight, else exhausted. Stand-in values, replaced by the source's exact thresholds when it lands.
 */
export const LEVEL_THRESHOLDS = { ok: 0.5, tight: 0 } as const;

const levelFor = (left: number): ProviderView["level"] => {
  if (left > LEVEL_THRESHOLDS.ok) {
    return "ok";
  }
  return left > LEVEL_THRESHOLDS.tight ? "tight" : "exhausted";
};

/** What the level is computed from: the live remaining share of the limit at `now`. */
export const levelInput = (pool: Pool, name: string, now: number) => {
  const provider = PROVIDERS.get(name);
  if (provider === undefined) {
    return Number.NaN;
  }
  const { start } = periodOf(provider, now);
  const floor = Math.floor(now / QUARTER) * QUARTER;
  const done = quarters(start, floor).reduce(
    (sum, quarter) => sum + drawIn(pool, name, quarter),
    0
  );
  const live = done + (drawIn(pool, name, floor) * (now - floor)) / QUARTER;
  return (provider.limit - live) / provider.limit;
};

/** Whether some level threshold lies between two level inputs. */
export const crossesThreshold = (a: number, b: number) =>
  Object.values(LEVEL_THRESHOLDS).some(
    (threshold) => Math.min(a, b) <= threshold && threshold < Math.max(a, b)
  );

/** Whether every quarter since the provider's last reset at `now` had three or more members. */
export const chainHolds = (pool: Pool, name: string, now: number) => {
  const provider = PROVIDERS.get(name);
  if (provider === undefined) {
    return false;
  }
  const floor = Math.floor(now / QUARTER) * QUARTER;
  return quarters(periodOf(provider, now).start, floor).every((quarter) =>
    certified(pool, name, quarter)
  );
};

/** The fewest members active in a quarter since the provider's last reset at `now`. */
export const fewestActive = (pool: Pool, name: string, now: number) => {
  const provider = PROVIDERS.get(name);
  if (provider === undefined) {
    return 0;
  }
  const floor = Math.floor(now / QUARTER) * QUARTER;
  return Math.min(
    ...quarters(periodOf(provider, now).start, floor).map(
      (quarter) => activeIn(pool, name, quarter).length
    )
  );
};

// Healthy counts accounts by connection and health-check state only: quota exhaustion, rate-limit
// holds and saturation never change it, so it is fixed per provider here.
const providerAt = (
  pool: Pool,
  name: string,
  provider: Provider,
  now: number
): ProviderView => ({
  deficit: null,
  exactAt: null,
  exhaustionAt: null,
  healthy: provider.healthy,
  level: levelFor(levelInput(pool, name, now)),
  nextResetAt: periodOf(provider, now).end,
  paid: provider.paid,
  provider: name,
  unit: null,
});

// From an independent health check, with no member's requests behind it.
const HEARTBEAT: IncidentView = {
  kind: "heartbeat",
  openedAt: null,
  provider: "codex",
  severity: "warning",
  updatedAt: null,
};

/** What the stand-in answers at `now`: no usage incident, since no exact figure is published. */
export const statusAt = (pool: Pool, now: number): StatusView => ({
  asOf: Math.floor(now / QUARTER) * QUARTER,
  incidents: [HEARTBEAT],
  providers: [...PROVIDERS].map(([name, provider]) =>
    providerAt(pool, name, provider, now)
  ),
});
