import type {
  IncidentView,
  ProviderView,
  StatusView,
} from "../../src/team/panels-contract.ts";
// A synthetic pool and a stand-in for watch::status that answers from it by the agreed rule.
//
// Ground truth: who drew how much on which provider in each 15-minute quarter. Teams of one, two,
// three and five members; one provider used by eight members, the other only by the team of two
// minus one, a slice under three. The stand-in always publishes the level, the account counts, the
// next reset and incidents from independent checks. Exact figures that move with draw are readings
// at quarter ends, published only when every quarter since the provider's last reset is certified
// (three or more distinct members active); after an uncertified quarter they stay null until the
// next reset. Withheld is null, exactly as no data.
import type { Figure } from "./audit.ts";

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

const START = T - DAY;
const END = T + DAY + 2 * HOUR;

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

const quarters = (from: number, to: number) =>
  Array.from({ length: Math.max(0, (to - from) / QUARTER) }, (_, index) => {
    const at = from + index * QUARTER;
    return at;
  });

// The next day's claude period opens at 10:00; its second quarter has one member alone.
const ALONE = T + DAY - 2 * HOUR + QUARTER;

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

const activeIn = (pool: Pool, provider: string, quarter: number) =>
  MEMBERS.filter((member) => pool.has(variable(member, provider, quarter)));

const drawIn = (pool: Pool, provider: string, quarter: number) =>
  activeIn(pool, provider, quarter).reduce(
    (sum, member) => sum + (pool.get(variable(member, provider, quarter)) ?? 0),
    0
  );

export const certified = (pool: Pool, provider: string, quarter: number) =>
  activeIn(pool, provider, quarter).length >= 3;

const periodOf = (provider: Provider, now: number) => {
  const start =
    provider.firstReset +
    Math.floor((now - provider.firstReset) / provider.period) * provider.period;
  return { end: start + provider.period, start };
};

/**
 * How readings are gated: `every-quarter` is the agreed rule; `distinct` publishes a reading when
 * the interval since the previous one has three distinct members, whatever its quarters, and is
 * kept only to show what the audit catches.
 */
export type Gate = "every-quarter" | "distinct";

/** The quarter end of the latest published reading at `now`, or null. */
export const readingAt = (
  pool: Pool,
  name: string,
  now: number,
  gate: Gate
): number | null => {
  const provider = PROVIDERS.get(name);
  if (provider === undefined) {
    return null;
  }
  const { start } = periodOf(provider, now);
  const floor = Math.floor(now / QUARTER) * QUARTER;
  let published: number | null = null;
  const since = new Set<string>();
  for (const quarter of quarters(start, floor)) {
    if (gate === "every-quarter" && !certified(pool, name, quarter)) {
      return null;
    }
    for (const member of activeIn(pool, name, quarter)) {
      since.add(member);
    }
    if (since.size >= 3) {
      published = quarter + QUARTER;
      since.clear();
    }
  }
  return published;
};

const levelFor = (left: number): ProviderView["level"] => {
  if (left > 0.5) {
    return "ok";
  }
  return left > 0 ? "tight" : "exhausted";
};

const providerAt = (
  pool: Pool,
  name: string,
  provider: Provider,
  now: number,
  gate: Gate
): ProviderView => {
  const { start, end } = periodOf(provider, now);
  const floor = Math.floor(now / QUARTER) * QUARTER;
  const done = quarters(start, floor).reduce(
    (sum, quarter) => sum + drawIn(pool, name, quarter),
    0
  );
  const live = done + (drawIn(pool, name, floor) * (now - floor)) / QUARTER;
  const left = (provider.limit - live) / provider.limit;
  const exactAt = readingAt(pool, name, now, gate);
  const exact =
    exactAt === null
      ? null
      : quarters(start, exactAt).reduce(
          (sum, quarter) => sum + drawIn(pool, name, quarter),
          0
        );
  const rate =
    exact === null || exactAt === null ? 0 : exact / (exactAt - start);
  const remaining = exact === null ? 0 : provider.limit - exact;
  return {
    deficit:
      exactAt === null ? null : Math.round(rate * (end - exactAt) - remaining),
    exactAt,
    exhaustionAt:
      exactAt === null
        ? null
        : Math.floor((exactAt + remaining / rate) / 60_000) * 60_000,
    healthy: provider.healthy,
    level: levelFor(left),
    nextResetAt: end,
    paid: provider.paid,
    provider: name,
    unit: "tokens",
  };
};

// From an independent health check, with no member's requests behind it.
const HEARTBEAT: IncidentView = {
  kind: "heartbeat",
  openedAt: null,
  provider: "codex",
  severity: "warning",
  updatedAt: null,
};

/** What the stand-in answers at `now`. */
export const statusAt = (pool: Pool, now: number, gate: Gate): StatusView => {
  const providers = [...PROVIDERS].map(([name, provider]) =>
    providerAt(pool, name, provider, now, gate)
  );
  // A usage incident only where the exact figures behind it are published.
  const quota = providers.flatMap((view): IncidentView[] =>
    view.deficit !== null && view.deficit > 0
      ? [
          {
            kind: "quota",
            openedAt: null,
            provider: view.provider,
            severity: "critical",
            updatedAt: null,
          },
        ]
      : []
  );
  return {
    asOf: Math.floor(now / QUARTER) * QUARTER,
    incidents: [HEARTBEAT, ...quota],
    providers,
  };
};

/** Each variable's member, for the audit. */
export const owners = (pool: Pool) =>
  Object.fromEntries(
    [...pool.keys()].map((key) => [key, key.split("|")[0] ?? key])
  );

/** A published reading as the ground truth's draws it sums: every draw since the reset. */
export const readingFigure = (
  pool: Pool,
  name: string,
  now: number,
  exactAt: number
): Figure => {
  const provider = PROVIDERS.get(name);
  const start =
    provider === undefined ? exactAt : periodOf(provider, now).start;
  return {
    id: `${name}@${exactAt}`,
    terms: Object.fromEntries(
      quarters(start, exactAt).flatMap((quarter) =>
        activeIn(pool, name, quarter).map((member) => [
          variable(member, name, quarter),
          1,
        ])
      )
    ),
  };
};

/** Every certified quarter's pool draw per provider, as the finest figure another function may publish. */
export const certifiedQuarterFigures = (pool: Pool): Figure[] =>
  [...PROVIDERS.keys()].flatMap((name) =>
    quarters(START, END).flatMap((quarter) =>
      certified(pool, name, quarter)
        ? [
            {
              id: `${name}#${quarter}`,
              terms: Object.fromEntries(
                activeIn(pool, name, quarter).map((member) => [
                  variable(member, name, quarter),
                  1,
                ])
              ),
            },
          ]
        : []
    )
  );
