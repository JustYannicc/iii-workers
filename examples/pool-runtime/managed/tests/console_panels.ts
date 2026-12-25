// Gateway's own page, port checks and panel contracts with made-up figures, for console_page.mjs.
// HEALTHY is the figure that tells one generation of the pool from the next.
import { Effect, Layer } from "effect";

import {
  consolePage,
  implement,
  layer,
  runMain,
  serve,
} from "../../../../packages/iii-effect/src/index.ts";
import {
  closedWeeks,
  reportClients,
  unavailableWeek,
} from "../../../../packages/pools-tools/src/report.ts";
import { consoleChecks } from "../../../../workers/gateway/src/managed/console.ts";
import { CONSOLE_NAMESPACE } from "../../../../workers/gateway/src/managed/namespaces.ts";
import { workerOptions } from "../../../../workers/gateway/src/managed/worker-options.ts";
import { poolModeLive } from "../../../../workers/gateway/src/pool-handlers.ts";
import {
  teamClaudeWeeks,
  teamForecast,
  teamGauges,
  teamHealth,
  teamLiveLimits,
  teamPlanningStatus,
  teamPool,
  teamTools,
  teamUsage,
} from "../../../../workers/gateway/src/team/panels-contract.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const quarter = 15 * minute;
const healthy = Number(process.env.HEALTHY ?? "3");
const next = (ms: number) => Math.ceil((Date.now() + ms) / minute) * minute;

const limit = (
  provider: "claude" | "codex",
  name: "Session" | "Weekly" | "Fable",
  percent: number,
  resets: number
) => {
  const observedAt = Date.now() - 5000;
  return {
    cadence: "live",
    measured: 4,
    name,
    nextReset: next(resets),
    observedAt,
    percent,
    provider,
    resetTogether: false,
    total: 4,
    validUntil: observedAt + 2 * minute,
    without: 0,
  } as const;
};
const gauge = (provider: string, sparePercent: number, speed: number) =>
  ({
    additional: 0,
    additionalAtZero: 0,
    bindingAt: null,
    bound: "weekly",
    distancePoints: Math.abs(sparePercent - 20),
    expiresAt: Date.now() + 10 * minute,
    observedAt: Date.now() - minute,
    provider,
    relation: sparePercent < 20 ? "below" : "above",
    reservePercent: 20,
    sparePercent,
    speed,
    state: "ready",
    subscriptions: 4,
    weeks: 4,
    window: "week",
  }) as const;
const forecast = (provider: string, required: number, additional: number) =>
  ({
    additional,
    baseline: null,
    bindingAt: null,
    demand: null,
    healthy,
    monthlyUsd: required * 100,
    paid: 4,
    peakGap: null,
    provider,
    quality: "ready",
    reason: null,
    required,
    weeklyGap: null,
  }) as const;
const usage = (from: number, days: number, tokens: number) => ({
  from,
  pool: { tokens },
  state: "complete" as const,
  teams: [
    { team: "design", totals: { tokens: Math.round(tokens * 0.3) } },
    { team: "engineering", totals: { tokens: Math.round(tokens * 0.7) } },
  ],
  to: from + days * day,
  tokensPerPersonPerDay: Math.round(tokens / days / 12),
});

const panels = [
  implement(teamPool, () => Effect.succeed({ protocol: 1, ready: true })),
  implement(teamPlanningStatus, () =>
    Effect.succeed({
      expiresAt: Date.now() + 40_000,
      storage: false,
      timing: 21,
    })
  ),
  implement(teamLiveLimits, () => {
    const asOf = Math.floor(Date.now() / quarter) * quarter;
    return Effect.succeed({
      asOf,
      expiresAt: asOf + quarter,
      reservePercent: 20,
      rows: [
        limit("claude", "Session", 71.5, 2 * hour),
        limit("claude", "Weekly", 46.25, 3 * day),
        limit("claude", "Fable", 18, 3 * day),
        limit("codex", "Session", 88, 3 * hour),
        limit("codex", "Weekly", 62.75, 5 * day),
      ],
    });
  }),
  implement(teamGauges, () =>
    Effect.succeed({
      projectedAt: Date.now(),
      providers: [gauge("claude", 24, 3), gauge("codex", 52, 2)],
    })
  ),
  implement(teamHealth, () =>
    Effect.succeed({
      asOf: Date.now(),
      incidents: [],
      providers: ["claude", "codex"].map((provider) => ({
        deficit: null,
        exactAt: null,
        exhaustionAt: null,
        healthy,
        level: "ok" as const,
        nextResetAt: next(2 * hour),
        paid: 4,
        provider,
        unit: null,
      })),
    })
  ),
  implement(teamClaudeWeeks, () =>
    Effect.succeed({
      expiresAt: Date.now() + minute,
      groups: [
        {
          accounts: 1,
          alternative: "sonnet" as const,
          blocked: "opus" as const,
        },
      ],
      incomplete: false,
      resets: [{ accounts: 1, at: next(day), family: "opus" as const }],
    })
  ),
  implement(teamUsage, ({ days }) => {
    const midnight = Math.floor(Date.now() / day) * day;
    return Effect.succeed({
      current: usage(midnight - days * day, days, days * 41_000_000),
      previous: usage(midnight - 2 * days * day, days, days * 37_500_000),
      unequalExposure: false,
      zone: "UTC",
    });
  }),
  implement(teamTools, () =>
    Effect.succeed({
      clients: reportClients,
      weeks: closedWeeks(Date.now()).map((week, index) => ({
        ...unavailableWeek(week),
        actions: [
          {
            action: "unknown" as const,
            connector: "unknown" as const,
            count: 900 + index * 120,
            failures: null,
          },
        ],
        count: 900 + index * 120,
        recognized: 0,
      })),
    })
  ),
  implement(teamForecast, ({ teamSizes }) =>
    Effect.succeed({
      asOf: Date.now(),
      enrolled: 12,
      maxAdded: 50 as const,
      stages: [0, ...teamSizes].map((added) => ({
        annualUsd: 12 * (800 + added * 50),
        headcount: 12 + added,
        incrementalMonthlyUsd: added * 50,
        monthEndUsd: 800 + added * 50,
        providers: [
          forecast("claude", 4 + Math.ceil(added / 4), Math.ceil(added / 4)),
          forecast("codex", 3 + Math.ceil(added / 6), Math.ceil(added / 6)),
        ],
      })),
    })
  ),
] as const;

runMain(
  Layer.merge(
    serve(...consoleChecks, poolModeLive("team"), ...panels),
    consolePage(
      new URL("../../../../workers/gateway/ui/dist/", import.meta.url),
      { namespace: CONSOLE_NAMESPACE, script: "pool.js" }
    )
  ).pipe(
    Layer.provide(
      layer({
        ...workerOptions({ console: true, page: "team" }),
        description: "Gateway's page with made-up figures.",
        name: "gateway",
        version: "0.0.0",
      })
    )
  )
);
