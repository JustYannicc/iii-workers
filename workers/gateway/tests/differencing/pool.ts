// The synthetic pool's ground truth: who drew how much on which provider in each 15-minute
// quarter, and when a member's first request in a quarter came. Teams of one, two, three and five
// members; one provider used by eight members on a calendar-day window, the other only by the
// team of two minus one, a slice under three, on a window that starts on first use.

export const QUARTER = 15 * 60_000;
export const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;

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

/** How a provider's window resets: at each UTC midnight, or a period after its first use. */
export type Reset =
  | { readonly kind: "calendar-day" }
  | { readonly kind: "first-use"; readonly period: number };

export interface Provider {
  readonly limit: number;
  readonly reset: Reset;
  /** Its accounts, all connected; a calendar window's limit is shared by them all. */
  readonly accounts: readonly string[];
  readonly users: readonly string[];
  readonly draw: readonly [number, number];
}

export const PROVIDERS = new Map<string, Provider>([
  [
    "claude",
    {
      accounts: ["claude-a", "claude-b", "claude-c", "claude-d"],
      draw: [20, 120],
      limit: 80_000,
      reset: { kind: "calendar-day" },
      users: [...TEAMS.t3, ...TEAMS.t5],
    },
  ],
  [
    "codex",
    {
      accounts: ["codex-a"],
      draw: [5, 30],
      limit: 10_000,
      reset: { kind: "first-use", period: 5 * HOUR },
      users: ["m1", "m2"],
    },
  ],
]);

export const START = T - DAY;
export const END = T + DAY + 2 * HOUR;

/** One member's draw on one provider in one quarter: the audit's variable. */
export const variable = (member: string, provider: string, quarter: number) =>
  `${member}|${provider}|${quarter}`;

const FIRST = "first|";

/** Where a member's first request on a provider is kept, when it is not at a quarter's start. */
const firstKey = (member: string, provider: string) =>
  `${FIRST}${member}|${provider}`;

/**
 * Draws by variable, a member idle in a quarter having none, and, under `first|<member>|<provider>`,
 * the instant of a member's first request when it falls inside a quarter rather than at its start.
 */
export type Pool = ReadonlyMap<string, number>;

const generator = (start: number) => {
  let seed = start;
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
};

export const quarters = (from: number, to: number) =>
  Array.from(
    { length: Math.max(0, Math.ceil((to - from) / QUARTER)) },
    (_, index) => from + index * QUARTER
  );

// On the next day, the quarter from 10:15 has one member alone on claude.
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

/** The same pool with a member's first request on a provider at `at`, inside its quarter. */
export const withFirstRequest = (
  pool: Pool,
  member: string,
  provider: string,
  at: number
): Pool => new Map([...pool, [firstKey(member, provider), at]]);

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

export const certified = (pool: Pool, provider: string, quarter: number) =>
  activeIn(pool, provider, quarter).length >= 3;

/** One request's worth of draw: who, when and how much. */
export interface Draw {
  readonly member: string;
  readonly at: number;
  readonly amount: number;
}

/** Every draw on a provider, in time order: at its quarter's start, or at a first request inside it. */
export const drawsOn = (pool: Pool, provider: string): Draw[] => {
  const found: Draw[] = [];
  for (const [key, amount] of pool) {
    const [member = "", name, quarterText] = key.split("|");
    if (!key.startsWith(FIRST) && name === provider) {
      const quarter = Number(quarterText);
      const first = pool.get(firstKey(member, provider));
      const inside =
        first !== undefined && first >= quarter && first < quarter + QUARTER;
      found.push({ amount, at: inside ? first : quarter, member });
    }
  }
  return found.toSorted((a, b) => a.at - b.at);
};

/** Each variable's member, for the audit. */
export const owners = (pool: Pool) =>
  Object.fromEntries(
    [...pool.keys()].flatMap((key) =>
      key.startsWith(FIRST) ? [] : [[key, key.split("|")[0] ?? key] as const]
    )
  );
