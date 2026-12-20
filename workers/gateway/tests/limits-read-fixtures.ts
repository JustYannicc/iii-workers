// The agreed cases of `GET /v1/iii/limits`, each a reading, the models a key sees and the answer
// expected at NOW (2026-12-20 12:00Z). Figures are invented; the live shape (five Claude accounts,
// two serving, three spent until different times) is kept with figures of its own.
import type { PoolReading } from "../src/limits-pool.ts";
import {
  credentialQuota,
  FABLE,
  modelCooldown,
  OPUS,
  reading,
  win,
} from "./limits-pool-builders.ts";

/** A display window's fields a test pins; a key left out must be absent from the answer. */
export interface ShownWindow {
  readonly id: string;
  readonly provider: string;
  readonly kind: string;
  readonly constraint: string;
  readonly windowDurationMins?: number;
  readonly modelIds?: readonly string[];
  readonly usedPercent: number | null;
  readonly effectiveUsedPercent: number | null;
  readonly weighting: "assumed_equal";
  readonly resetsAt?: string;
  readonly effectiveResetsAt?: string;
}

export interface LimitsCase {
  readonly name: string;
  readonly keyModels: readonly string[];
  readonly reading: PoolReading;
  readonly expected: {
    readonly complete?: boolean;
    readonly pool?: {
      readonly available: boolean;
      readonly resetsAt: string | null;
    };
    readonly recovery?: readonly {
      readonly modelIds: readonly string[];
      readonly state: string;
      readonly resetsAt: string | null;
    }[];
    readonly display?: readonly ShownWindow[];
  };
}

const at = (time: string) => `2026-12-${time}.000Z`;
const Q = "quota" as const;

const claude5h = {
  constraint: Q,
  id: "five_hour",
  kind: "session",
  provider: "claude",
  weighting: "assumed_equal",
  windowDurationMins: 300,
} as const;
const claude7d = {
  constraint: Q,
  id: "seven_day",
  kind: "weekly",
  provider: "claude",
  weighting: "assumed_equal",
  windowDurationMins: 10_080,
} as const;
const claudeOi = {
  constraint: "unknown",
  id: "iii_other_1",
  kind: "other",
  provider: "claude",
  weighting: "assumed_equal",
} as const;
const codex = {
  constraint: Q,
  provider: "codex",
  weighting: "assumed_equal",
} as const;

const available = (...modelIds: string[]) => ({
  modelIds,
  resetsAt: null,
  state: "available",
});
const exhausted = (resetsAt: string, ...modelIds: string[]) => ({
  modelIds,
  resetsAt,
  state: "exhausted",
});
const OPEN = { available: true, resetsAt: null } as const;

/** Account B of F1, alone in F1b: its session has room, its week is spent. */
const weekSpent = {
  cooldowns: [credentialQuota(at("20T15:00:00"))],
  down: true,
  models: [OPUS],
  windows: [
    win("5h", 10, at("20T15:20:00")),
    win("7d", 100, at("20T15:00:00")),
  ],
};

// The live shape. A1 and A5 serve both models; A2, A3 and A4 are spent until different times,
// with model cooldowns that differ by model; A5 has a second account-wide window.
const A1 = {
  models: [OPUS, FABLE],
  modelLimits: {
    [FABLE]: [
      win("7d", 33, at("26T03:00:00")),
      win("7d_oi", 17, at("26T03:00:00")),
    ],
    [OPUS]: [win("7d", 31, at("26T03:00:00"))],
  },
  windows: [win("7d", 31, at("26T03:00:00"))],
};
const A2 = {
  cooldowns: [
    credentialQuota(at("22T04:00:24")),
    modelCooldown(OPUS, "quota", at("22T04:00:24")),
  ],
  down: true,
  models: [OPUS, FABLE],
  modelLimits: { [OPUS]: [win("7d", 100, at("22T04:00:00"))] },
  windows: [win("7d", 100, at("22T04:00:00"))],
};
const A3 = {
  cooldowns: [
    credentialQuota(at("20T19:30:36")),
    modelCooldown(OPUS, "quota", at("20T19:30:36")),
  ],
  down: true,
  models: [OPUS, FABLE],
  modelLimits: { [OPUS]: [win("7d", 100, at("20T19:30:00"))] },
  windows: [win("7d", 100, at("20T19:30:00"))],
};
const A4 = {
  cooldowns: [
    credentialQuota(at("25T02:00:12")),
    modelCooldown(FABLE, "credential_quota", at("25T02:00:12")),
    modelCooldown(OPUS, "quota", at("25T02:00:12")),
  ],
  down: true,
  models: [OPUS, FABLE],
  modelLimits: {
    [FABLE]: [
      win("7d", 97, at("25T02:00:00")),
      win("7d_oi", 52, at("25T02:00:00")),
    ],
    [OPUS]: [win("7d", 100, at("25T02:00:00"))],
  },
  windows: [win("7d", 100, at("25T02:00:00"))],
};
const A5 = {
  models: [OPUS, FABLE],
  modelLimits: {
    [FABLE]: [
      win("7d", 47, at("26T06:00:00")),
      win("7d_oi", 29, at("26T06:00:00")),
    ],
    [OPUS]: [win("7d", 47, at("26T06:00:00"))],
  },
  windows: [
    win("7d", 47, at("26T06:00:00")),
    win("7d_oi", 29, at("26T06:00:00")),
  ],
};
/** An account of the live shape spent as well, until its own weekly reset. */
const spentToo = (spec: typeof A1, resetsAt: string) => ({
  ...spec,
  cooldowns: [credentialQuota(resetsAt)],
  down: true,
  windows: spec.windows.map((window) =>
    window.name === "7d" ? win("7d", 100, resetsAt) : window
  ),
});

/** The per-model windows of the live shape: opus from all five; fable's from three, so withheld. */
const liveModelScoped: readonly ShownWindow[] = [
  {
    ...claude7d,
    effectiveResetsAt: at("20T19:30:00"),
    effectiveUsedPercent: 75.6,
    modelIds: [OPUS],
    resetsAt: at("20T19:30:00"),
    usedPercent: 75.6,
  },
  {
    ...claude7d,
    effectiveUsedPercent: null,
    modelIds: [FABLE],
    usedPercent: null,
  },
  {
    ...claudeOi,
    id: "iii_other_2",
    effectiveUsedPercent: null,
    modelIds: [FABLE],
    usedPercent: null,
  },
];

const planOf = (plan: string | undefined) =>
  plan === undefined ? {} : { plan };

const plain = (
  a: number,
  b: number,
  plans: readonly (string | undefined)[] = []
) =>
  reading({
    A: {
      models: [OPUS],
      ...planOf(plans[0]),
      windows: [win("7d", a, at(a >= 100 ? "20T17:00:00" : "22T14:00:00"))],
    },
    B: {
      models: [OPUS],
      ...planOf(plans[1]),
      windows: [win("7d", b, at(b === 0 ? "26T18:00:00" : "23T06:40:00"))],
    },
  });

export const LIMITS_CASES: readonly LimitsCase[] = [
  {
    expected: {
      complete: true,
      display: [
        {
          ...claude5h,
          effectiveResetsAt: at("20T13:00:00"),
          effectiveUsedPercent: 100,
          resetsAt: at("20T13:00:00"),
          usedPercent: 55,
        },
        {
          ...claude7d,
          effectiveResetsAt: at("20T15:00:00"),
          effectiveUsedPercent: 55,
          resetsAt: at("20T15:00:00"),
          usedPercent: 55,
        },
      ],
      pool: { available: false, resetsAt: at("20T13:00:00") },
      recovery: [exhausted(at("20T13:00:00"), OPUS)],
    },
    keyModels: [OPUS],
    name: "F1 split windows: A out on its session until +60, B on its week until +180",
    reading: reading({
      A: {
        cooldowns: [credentialQuota(at("20T13:00:00"))],
        down: true,
        models: [OPUS],
        windows: [
          win("5h", 100, at("20T13:00:00")),
          win("7d", 10, at("23T23:20:00")),
        ],
      },
      B: weekSpent,
    }),
  },
  {
    expected: {
      display: [
        {
          ...claude5h,
          effectiveResetsAt: at("20T15:00:00"),
          effectiveUsedPercent: 100,
          resetsAt: at("20T15:20:00"),
          usedPercent: 10,
        },
        {
          ...claude7d,
          effectiveResetsAt: at("20T15:00:00"),
          effectiveUsedPercent: 100,
          resetsAt: at("20T15:00:00"),
          usedPercent: 100,
        },
      ],
      pool: { available: false, resetsAt: at("20T15:00:00") },
      recovery: [exhausted(at("20T15:00:00"), OPUS)],
    },
    keyModels: [OPUS],
    name: "F1b B alone: the session refills when the week unlocks, not at its own later reset",
    reading: reading({ B: weekSpent }),
  },
  {
    expected: {
      complete: true,
      display: [
        {
          ...claude5h,
          effectiveResetsAt: at("20T15:00:00"),
          effectiveUsedPercent: 100,
          resetsAt: at("20T13:00:00"),
          usedPercent: 100,
        },
        {
          ...claude7d,
          effectiveResetsAt: at("20T14:00:00"),
          effectiveUsedPercent: 100,
          resetsAt: at("20T14:00:00"),
          usedPercent: 100,
        },
      ],
      pool: { available: false, resetsAt: at("20T15:00:00") },
      recovery: [exhausted(at("20T15:00:00"), OPUS)],
    },
    keyModels: [OPUS],
    name: "F2 latest of an account's own blocks, earliest of the pool's accounts",
    reading: reading({
      A: {
        cooldowns: [credentialQuota(at("20T16:00:00"))],
        down: true,
        models: [OPUS],
        windows: [
          win("5h", 100, at("20T13:00:00")),
          win("7d", 100, at("20T16:00:00")),
        ],
      },
      B: {
        cooldowns: [credentialQuota(at("20T15:00:00"))],
        down: true,
        models: [OPUS],
        windows: [
          win("5h", 100, at("20T15:00:00")),
          win("7d", 100, at("20T14:00:00")),
        ],
      },
    }),
  },
  {
    expected: {
      complete: true,
      display: [
        {
          ...claude7d,
          effectiveResetsAt: at("20T17:00:00"),
          effectiveUsedPercent: 100,
          modelIds: [OPUS],
          resetsAt: at("20T17:00:00"),
          usedPercent: 100,
        },
        {
          ...claude7d,
          effectiveResetsAt: at("24T16:00:00"),
          effectiveUsedPercent: 40,
          modelIds: [FABLE],
          resetsAt: at("24T16:00:00"),
          usedPercent: 40,
        },
      ],
      pool: OPEN,
      recovery: [exhausted(at("20T17:00:00"), OPUS), available(FABLE)],
    },
    keyModels: [OPUS, FABLE],
    name: "F3 split models: A serves only opus and is spent, B only fable and has room",
    reading: reading({
      A: {
        cooldowns: [credentialQuota(at("20T17:00:00"))],
        down: true,
        models: [OPUS],
        windows: [win("7d", 100, at("20T17:00:00"))],
      },
      B: { models: [FABLE], windows: [win("7d", 40, at("24T16:00:00"))] },
    }),
  },
  {
    expected: {
      complete: true,
      display: [
        {
          ...claude7d,
          effectiveResetsAt: at("20T19:30:00"),
          effectiveUsedPercent: 75.6,
          resetsAt: at("20T19:30:00"),
          usedPercent: 75.6,
        },
        { ...claudeOi, effectiveUsedPercent: null, usedPercent: null },
        ...liveModelScoped,
      ],
      pool: OPEN,
      recovery: [available(OPUS, FABLE)],
    },
    keyModels: [OPUS, FABLE],
    name: "F4 the live shape: two of five serve both models",
    reading: reading({ A1, A2, A3, A4, A5 }),
  },
  {
    expected: {
      complete: true,
      display: [
        {
          ...claude7d,
          effectiveResetsAt: at("20T19:30:00"),
          effectiveUsedPercent: 100,
          resetsAt: at("20T19:30:00"),
          usedPercent: 100,
        },
        { ...claudeOi, effectiveUsedPercent: null, usedPercent: null },
        ...liveModelScoped,
      ],
      pool: { available: false, resetsAt: at("20T19:30:36") },
      recovery: [exhausted(at("20T19:30:36"), OPUS, FABLE)],
    },
    keyModels: [OPUS, FABLE],
    name: "F4b the live shape with A1 and A5 spent too: A3's cooldown, later than its window, is first",
    reading: reading({
      A1: spentToo(A1, at("26T03:00:00")),
      A2,
      A3,
      A4,
      A5: spentToo(A5, at("26T06:00:00")),
    }),
  },
  {
    expected: {
      complete: true,
      display: [],
      pool: OPEN,
      recovery: [available("gemini-3-pro"), available("grok-5")],
    },
    keyModels: ["gemini-3-pro", "grok-5"],
    name: "F5 vendors without windows: available, nothing to show, not grouped across accounts",
    reading: reading({
      G: { kind: "antigravity", models: ["gemini-3-pro"] },
      X: { kind: "xai", models: ["grok-5"] },
    }),
  },
  {
    expected: {
      complete: false,
      display: [{ ...claude7d, effectiveUsedPercent: null, usedPercent: null }],
      pool: { available: false, resetsAt: null },
      recovery: [{ modelIds: [OPUS], resetsAt: null, state: "unknown" }],
    },
    keyModels: [OPUS],
    name: "F7 one account's model list unreadable while the other is spent: unknown",
    reading: reading({
      A: {
        cooldowns: [credentialQuota(at("20T14:00:00"))],
        down: true,
        models: [OPUS],
        windows: [win("7d", 100, at("20T14:00:00"))],
      },
      B: {
        down: true,
        models: null,
        windows: [win("7d", 50, at("23T06:40:00"))],
      },
    }),
  },
  {
    expected: {
      complete: true,
      display: [
        {
          ...claude7d,
          effectiveResetsAt: at("23T06:40:00"),
          effectiveUsedPercent: 20,
          resetsAt: at("23T06:40:00"),
          usedPercent: 20,
        },
      ],
      pool: { available: false, resetsAt: null },
      recovery: [{ modelIds: [OPUS], resetsAt: null, state: "unavailable" }],
    },
    keyModels: [OPUS],
    name: "F8 a non-quota outage: the only account down without a quota cooldown",
    reading: reading({
      A: {
        down: true,
        models: [OPUS],
        windows: [win("7d", 20, at("23T06:40:00"))],
      },
    }),
  },
  ...(
    [
      [
        "F9 plans present carry no weight",
        80,
        20,
        ["Pro", "Max 5x"],
        "22T14:00:00",
      ],
      ["F9u plans unknown: the same estimate", 80, 20, [], "22T14:00:00"],
      [
        "F9b a spent account beside an unused one, plans ignored",
        100,
        0,
        ["Max 5x", "Max 20x"],
        "20T17:00:00",
      ],
    ] as const
  ).map(([name, a, b, plans, resets]): LimitsCase => ({
    expected: {
      display: [
        {
          ...claude7d,
          effectiveResetsAt: at(resets),
          effectiveUsedPercent: 50,
          resetsAt: at(resets),
          usedPercent: 50,
        },
      ],
      pool: OPEN,
      recovery: [available(OPUS)],
    },
    keyModels: [OPUS],
    name,
    reading: plain(a, b, plans),
  })),
  {
    expected: {
      display: [
        {
          ...claude7d,
          effectiveResetsAt: at("22T14:00:00"),
          effectiveUsedPercent: 30,
          resetsAt: at("22T14:00:00"),
          usedPercent: 30,
        },
      ],
      recovery: [available(OPUS)],
    },
    keyModels: [OPUS],
    name: "F10 one shared allowance behind two accounts counts once",
    reading: reading({
      A: {
        email: "shared@example.com",
        models: [OPUS],
        windows: [win("7d", 60, at("22T14:00:00"))],
      },
      B: {
        email: "shared@example.com",
        models: [OPUS],
        windows: [win("7d", 60, at("22T14:00:00"))],
      },
      C: {
        email: "other@example.com",
        models: [OPUS],
        windows: [win("7d", 0, at("26T18:00:00"))],
      },
    }),
  },
  {
    expected: {
      display: [
        {
          ...codex,
          effectiveResetsAt: at("20T15:20:00"),
          effectiveUsedPercent: 30,
          id: "primary",
          kind: "session",
          resetsAt: at("20T15:20:00"),
          usedPercent: 30,
          windowDurationMins: 300,
        },
        {
          ...codex,
          effectiveResetsAt: "2027-01-03T09:20:00.000Z",
          effectiveUsedPercent: 70,
          id: "secondary",
          kind: "monthly",
          resetsAt: "2027-01-03T09:20:00.000Z",
          usedPercent: 70,
          windowDurationMins: 43_200,
        },
        {
          ...codex,
          effectiveResetsAt: at("26T01:20:00"),
          effectiveUsedPercent: 10,
          id: "secondary",
          kind: "weekly",
          resetsAt: at("26T01:20:00"),
          usedPercent: 10,
          windowDurationMins: 10_080,
        },
      ],
      recovery: [available("gpt-6-luna")],
    },
    keyModels: ["gpt-6-luna"],
    name: "F11 Codex positions, not kinds: a monthly and a weekly secondary are never pooled",
    reading: reading({
      X: {
        kind: "codex",
        models: ["gpt-6-luna"],
        windows: [
          win("primary", 40, at("20T15:20:00"), { minutes: 300 }),
          win("secondary", 70, "2027-01-03T09:20:00.000Z", { minutes: 43_200 }),
        ],
      },
      Y: {
        kind: "codex",
        models: ["gpt-6-luna"],
        windows: [
          win("primary", 20, at("20T16:10:00"), { minutes: 300 }),
          win("secondary", 10, at("26T01:20:00"), { minutes: 10_080 }),
        ],
      },
    }),
  },
  {
    expected: {
      display: [
        {
          ...codex,
          effectiveResetsAt: at("20T15:20:00"),
          effectiveUsedPercent: 40,
          id: "primary",
          kind: "session",
          resetsAt: at("20T15:20:00"),
          usedPercent: 40,
          windowDurationMins: 300,
        },
        {
          ...codex,
          effectiveResetsAt: "2027-01-03T09:20:00.000Z",
          effectiveUsedPercent: 100,
          id: "secondary",
          kind: "monthly",
          resetsAt: "2027-01-03T09:20:00.000Z",
          usedPercent: 100,
          windowDurationMins: 43_200,
        },
      ],
      pool: { available: false, resetsAt: "2027-01-03T09:20:00.000Z" },
      recovery: [exhausted("2027-01-03T09:20:00.000Z", "gpt-6-luna")],
    },
    keyModels: ["gpt-6-luna"],
    // Display: only a spent Claude week or Codex week blocks a session, so a spent month leaves the
    // session at 40. Recovery reads the blocks on its own: the spent account-wide month blocks X,
    // so the model is exhausted until the month resets.
    name: "F11b a spent monthly secondary does not block the session, and still blocks recovery",
    reading: reading({
      X: {
        kind: "codex",
        models: ["gpt-6-luna"],
        windows: [
          win("primary", 40, at("20T15:20:00"), { minutes: 300 }),
          win("secondary", 100, "2027-01-03T09:20:00.000Z", {
            minutes: 43_200,
          }),
        ],
      },
    }),
  },
];
