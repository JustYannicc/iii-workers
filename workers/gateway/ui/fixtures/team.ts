// Made-up answers for the team page: a pool with figures, one that is minutes old, and one whose
// reads have something to say. Nothing here comes from a real pool.
import * as Schema from "effect/Schema";
import type { LimitRow } from "health-contract/live-limits";
import { fakeConsole } from "iii-effect-ui/testing";

import {
  poolMode,
  teamClaudeWeeks,
  teamForecast,
  teamGauges,
  teamHealth,
  teamLiveLimits,
  teamPlanningStatus,
  teamPool,
  teamTools,
  teamUsage,
} from "../../src/contracts.ts";
import type {
  ForecastProviderView,
  ForecastView,
  ProviderView,
  StatusView,
} from "../../src/team/panels-contract.ts";
import type { PageGauge, PageGauges } from "../src/team/panels-state.ts";

type Answer = Parameters<typeof fakeConsole>[0];
export type TeamScene = "figures" | "young" | "warning" | "failed";

const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RESERVE = 20;

const limits = (now: number, scene: TeamScene) => {
  const asOf = Math.floor(now / QUARTER) * QUARTER;
  const minute = Math.floor(now / MINUTE) * MINUTE;
  const row = (
    provider: LimitRow["provider"],
    name: LimitRow["name"],
    percent: number,
    resetIn: number,
    total: number,
    measured = total
  ) => ({
    cadence: "live",
    measured,
    name,
    nextReset: minute + resetIn,
    observedAt: now - 10_000,
    percent,
    provider,
    resetTogether: false,
    total,
    validUntil: now + 100_000,
    without: 0,
  });
  // In the warning scene one of five Codex accounts could not be read.
  const [total, measured] = scene === "warning" ? [5, 4] : [3, 3];
  return {
    asOf,
    expiresAt: asOf + QUARTER,
    reservePercent: RESERVE,
    rows: [
      row("claude", "Session", 71, 2 * HOUR, 4),
      row("claude", "Weekly", 46, 38 * HOUR, 4),
      row("claude", "Opus", 12, 38 * HOUR, 4),
      row("codex", "Session", 88, 3 * HOUR, total, measured),
      row("codex", "Weekly", 64, 61 * HOUR, total, measured),
    ],
  };
};

const estimate = (now: number, provider: string, sparePercent: number) =>
  ({
    additional: 0,
    additionalAtZero: 0,
    bindingAt: null,
    bound: "weekly",
    distancePoints: Math.abs(sparePercent - RESERVE),
    expiresAt: now + 110_000,
    observedAt: now - 10_000,
    provider,
    relation: "above",
    reservePercent: RESERVE,
    sparePercent,
    state: "ready",
    subscriptions: 4,
    weeks: 4,
    window: "week",
  }) satisfies PageGauge;

const gauges = (now: number, scene: TeamScene): PageGauges => {
  if (scene === "young") {
    return {
      providers: ["claude", "codex"].map((provider) => ({
        observedAt: now - 10_000,
        provider,
        state: "learning",
      })),
    };
  }
  const codex = estimate(now, "codex", 58);
  return scene === "warning"
    ? {
        projectedAt: now - 2 * MINUTE,
        providers: [
          {
            ...estimate(now, "claude", 0),
            additional: 3,
            additionalAtZero: 2,
            relation: "below",
          },
          { ...codex, accounts: { measured: 4, unknown: 1 }, upperBound: true },
        ],
      }
    : {
        projectedAt: now - 2 * MINUTE,
        providers: [
          estimate(now, "claude", 34),
          { ...codex, subscriptions: 3 },
        ],
      };
};

const health = (now: number, scene: TeamScene): StatusView => {
  const provider = (
    name: string,
    healthy: number,
    paid: number,
    level: ProviderView["level"]
  ) => ({
    deficit: null,
    exactAt: null,
    exhaustionAt: null,
    healthy,
    level,
    nextResetAt:
      scene === "young" ? null : Math.floor(now / QUARTER) * QUARTER + DAY,
    paid,
    provider: name,
    unit: null,
  });
  const asOf = Math.floor(now / QUARTER) * QUARTER;
  if (scene === "young") {
    return {
      asOf,
      incidents: [],
      providers: [
        provider("claude", 2, 2, "unknown"),
        provider("codex", 2, 2, "unknown"),
      ],
    };
  }
  if (scene === "warning") {
    return {
      asOf,
      incidents: [
        {
          kind: "readings",
          openedAt: null,
          provider: "codex",
          severity: "warning",
          updatedAt: null,
        },
      ],
      providers: [
        provider("claude", 4, 4, "limited"),
        provider("codex", 4, 5, "tight"),
      ],
      unmeasured: [{ provider: "xai", slots: 2 }],
    };
  }
  return {
    asOf,
    incidents: [],
    providers: [provider("claude", 3, 4, "ok"), provider("codex", 3, 3, "ok")],
  };
};

const claudeWeeks = (now: number, scene: TeamScene) => {
  const at = Math.floor((now + 30 * HOUR) / MINUTE) * MINUTE;
  return {
    expiresAt: now + 100_000,
    groups:
      scene === "warning"
        ? [{ accounts: 2, alternative: "sonnet", blocked: "opus" }]
        : [],
    incomplete: false,
    resets:
      scene === "warning"
        ? [
            { accounts: 1, at, family: "opus" },
            { accounts: 1, at: null, family: "opus" },
          ]
        : [],
  };
};

const usage = (now: number, days: number, scene: TeamScene) => {
  const to = Math.floor(now / DAY) * DAY;
  const period = {
    from: to - days * DAY,
    state: "complete",
    teams: [],
    to,
    tokensPerPersonPerDay: null,
  };
  const missing = {
    ...period,
    enrollment: "unobserved",
    pool: null,
    state: "missing",
  };
  const current = {
    ...period,
    pool: { tokens: 41_000_000 * days },
    teams: [
      { team: "platform", totals: { tokens: 24_000_000 * days } },
      { team: "design", totals: { tokens: 11_000_000 * days } },
    ],
    tokensPerPersonPerDay: 3_416_666,
    ...(scene === "warning" && { enrollment: "partial" }),
  };
  return {
    current: scene === "young" ? missing : current,
    previous: missing,
    unequalExposure: false,
    zone: "UTC",
  };
};

const tools = (now: number, scene: TeamScene) => {
  // The week that closed last is released on its Tuesday.
  const tuesday = new Date(now - DAY);
  const monday =
    Math.floor(tuesday.getTime() / DAY) * DAY -
    ((tuesday.getUTCDay() + 6) % 7) * DAY;
  return {
    clients: [
      "Codex (successes only)",
      "Claude Code (successes and reported failures)",
    ],
    weeks: [4, 3, 2, 1].map((back) => {
      const week = new Date(monday - back * 7 * DAY).toISOString().slice(0, 10);
      return scene === "young" || back === 4
        ? { actions: [], count: null, failures: null, recognized: null, week }
        : {
            actions: [
              {
                action: "search_issues",
                connector: "jira",
                count: 412 - 31 * back,
                failures: 9,
              },
              {
                action: "unknown",
                connector: "unknown",
                count: 96,
                failures: null,
              },
            ],
            count: 508 - 31 * back,
            failures: 9,
            recognized: 412 - 31 * back,
            week,
          };
    }),
  };
};

const forecast = (now: number, scene: TeamScene): ForecastView => {
  const provider = (
    name: string,
    paid: number,
    required: number
  ): ForecastProviderView => ({
    additional: Math.max(0, required - paid),
    baseline: null,
    bindingAt: null,
    demand: null,
    healthy: paid,
    monthlyUsd: required * 200,
    paid,
    peakGap: null,
    provider: name,
    quality: scene === "young" ? "learning" : "ready",
    reason:
      scene === "young"
        ? "Fewer than two complete comparable periods are available"
        : null,
    required: scene === "young" ? null : required,
    weeklyGap: null,
  });
  return {
    asOf: now,
    enrolled: 12,
    maxAdded: 50,
    stages: [
      {
        annualUsd: null,
        headcount: 12,
        incrementalMonthlyUsd: null,
        monthEndUsd: scene === "figures" ? 1200 : null,
        providers: [
          provider("claude", 4, scene === "warning" ? 7 : 4),
          scene === "warning"
            ? {
                ...provider("codex", 5, 2),
                additional: null,
                exactNotComputed: true,
                healthy: 4,
                minimumAccounts: 2,
                monthlyUsd: null,
                quality: "review",
                reason: "Blocked work is not quantified",
                required: null,
              }
            : provider("codex", 3, 2),
        ],
      },
    ],
  };
};

/** What a team pool in `scene` answers. A read that fails there throws as the engine would. */
export const teamAnswers =
  (scene: TeamScene): Answer =>
  (id, payload) => {
    const now = Date.now();
    if (id === poolMode.id) {
      return { mode: "team" };
    }
    if (scene === "failed") {
      throw new Error("Offline");
    }
    switch (id) {
      case teamPool.id: {
        return { protocol: 1, ready: true };
      }
      case teamLiveLimits.id: {
        // No quarter hour has closed yet.
        if (scene === "young") {
          throw new Error("Subscription limits are unavailable.");
        }
        return limits(now, scene);
      }
      case teamGauges.id: {
        return gauges(now, scene);
      }
      case teamPlanningStatus.id: {
        return {
          expiresAt: now + 100_000,
          storage: false,
          timing: scene === "warning" ? 21 : "clear",
        };
      }
      case teamHealth.id: {
        return health(now, scene);
      }
      case teamClaudeWeeks.id: {
        return claudeWeeks(now, scene);
      }
      case teamUsage.id: {
        const { days } = Schema.decodeUnknownSync(teamUsage.input)(payload);
        return usage(now, days, scene);
      }
      case teamTools.id: {
        return tools(now, scene);
      }
      case teamForecast.id: {
        return forecast(now, scene);
      }
      default: {
        throw new Error(`No fixture for ${id}`);
      }
    }
  };

export const teamConsole = (scene: TeamScene) =>
  fakeConsole(teamAnswers(scene));
