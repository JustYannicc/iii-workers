import assert from "node:assert/strict";

import {
  closedWeeks,
  reportClients,
  unavailableWeek,
} from "@iii-workers/pools-tools/report";
import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { claudeWeeks } from "health-contract/claude-weeks-source";
import { forecast } from "health-contract/forecast";
import { gauges } from "health-contract/gauge-source";
import { liveLimits } from "health-contract/live-limits-source";
import { planningStatus } from "health-contract/planning-status-source";
import { status } from "health-contract/status";
import { call, eventText, serve, testLayer } from "iii-effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { status as poolStatus } from "managed-contract/status";
import { test } from "vitest";

import { teamUsage } from "../src/contracts.ts";
import { teamClaudeWeeksLive } from "../src/team/panel-claude-weeks.ts";
import { teamForecastLive } from "../src/team/panel-forecast.ts";
import { teamGaugesLive } from "../src/team/panel-gauges.ts";
import { teamHealthLive } from "../src/team/panel-health.ts";
import { teamLimitsLive } from "../src/team/panel-live-limits.ts";
import { teamPlanningStatusLive } from "../src/team/panel-planning-status.ts";
import { teamPoolLive } from "../src/team/panel-pool.ts";
import { teamToolsLive, toolsSource } from "../src/team/panel-tools.ts";
import { teamUsageLive, usageSource } from "../src/team/panel-usage.ts";
import {
  teamLiveLimits,
  teamClaudeWeeks,
  teamForecast,
  teamGauges,
  teamHealth,
  teamPlanningStatus,
  teamPool,
  teamTools,
} from "../src/team/panels-contract.ts";
import { configured } from "./team-world.ts";

const marker = "browser:planted-engine-field-a87";
const period = {
  from: 0,
  to: 1,
  state: "missing",
  pool: null,
  tokensPerPersonPerDay: null,
  teams: [],
};
const panels = [
  {
    panel: teamLiveLimits,
    source: liveLimits,
    input: {},
    answer: {
      cadence: "live",
      asOf: 1,
      expiresAt: 60_000,
      reservePercent: 20,
      rows: [],
    },
  },
  {
    panel: teamPlanningStatus,
    source: planningStatus,
    input: {},
    answer: { expiresAt: Date.now() + 60_000, timing: "clear", storage: false },
  },
  {
    panel: teamClaudeWeeks,
    source: claudeWeeks,
    input: {},
    answer: { expiresAt: 1, groups: [], resets: [], incomplete: false },
  },
  { panel: teamGauges, source: gauges, input: {}, answer: { providers: [] } },
  {
    panel: teamPool,
    source: poolStatus,
    input: {},
    answer: { protocol: 1, ready: true },
  },
  {
    panel: teamHealth,
    source: status,
    input: {},
    answer: { asOf: null, providers: [], incidents: [] },
  },
  {
    panel: teamTools,
    source: toolsSource,
    input: {},
    answer: {
      clients: reportClients,
      weeks: closedWeeks(Date.UTC(2026, 3, 1)).map(unavailableWeek),
    },
  },
  {
    panel: teamUsage,
    source: usageSource,
    input: { days: 7 },
    answer: {
      zone: "UTC",
      previous: period,
      current: period,
      unequalExposure: false,
    },
  },
  {
    panel: teamForecast,
    source: forecast,
    input: { teamSizes: [8] },
    answer: {
      asOf: null,
      enrolled: null,
      stages: [],
    },
  },
];

for (const { panel, source, input, answer } of panels) {
  // Send the whole wire object. The page's encoder runs before iii adds its field.
  const wire = defineFunction({
    id: panel.id,
    description: panel.description,
    input: Schema.Unknown,
    output: Schema.Unknown,
    readOnly: true,
  });
  const dispatch = async (
    worker: string,
    extra: { extra?: string; _caller_worker_id?: { marker: string } } = {}
  ) => {
    const events: WideEvent[] = [];
    const asked: unknown[] = [];
    const gateway = serve(
      teamPoolLive,
      teamForecastLive,
      teamGaugesLive,
      teamHealthLive,
      teamPlanningStatusLive,
      teamLimitsLive,
      teamClaudeWeeksLive,
      teamToolsLive,
      teamUsageLive
    ).pipe(
      Layer.provide(configured),
      Layer.provideMerge(
        testLayer({
          name: "gateway",
          caller: { worker },
          intercept: ({ functionId, payload }, proceed) => {
            if (functionId !== source.id) {
              return proceed;
            }
            asked.push(payload);
            return Effect.succeed(answer);
          },
          onEvent: (event) => {
            events.push(event);
          },
        })
      )
    );
    const result = await Effect.runPromise(
      call(wire, { ...input, _caller_worker_id: marker, ...extra }).pipe(
        Effect.result,
        Effect.provide(gateway)
      )
    );
    assert.equal(events.length, 1);
    for (const text of [
      eventText(events),
      JSON.stringify(result),
      JSON.stringify(asked),
    ]) {
      assert.ok(!text.includes(marker));
      assert.ok(!text.includes("_caller_worker_id"));
    }
    return { asked, result };
  };

  test(`${panel.id} sends just the page parameters to its source`, async () => {
    const { result, asked } = await dispatch("browser:panel");
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, answer);
    assert.deepEqual(asked, [input]);
  });

  test(`${panel.id} still checks the calling worker`, async () => {
    const { result, asked } = await dispatch("another-worker");
    assert.ok(
      result._tag === "Failure" && result.failure instanceof CallFailed
    );
    assert.equal(result.failure.code, "denied");
    assert.deepEqual(asked, []);
  });

  if (
    panel === teamLiveLimits ||
    panel === teamClaudeWeeks ||
    panel === teamPlanningStatus ||
    panel === teamGauges ||
    panel === teamTools ||
    panel === teamPool ||
    panel === teamForecast
  ) {
    test(`${panel.id} drops engine metadata when decoding`, () => {
      const decode = Schema.decodeUnknownSync(panel.json.input);
      assert.deepEqual(decode({ ...input, _caller_worker_id: marker }), input);
    });

    test(`${panel.id} refuses malformed metadata without echoing it`, async () => {
      const { result, asked } = await dispatch("browser:panel", {
        _caller_worker_id: { marker },
      });
      assert.ok(
        result._tag === "Failure" && result.failure instanceof CallFailed
      );
      assert.equal(result.failure.code, "invalid_input");
      assert.deepEqual(asked, []);
    });

    test(`${panel.id} refuses a second extra field before calling the source`, async () => {
      const { result, asked } = await dispatch("browser:panel", {
        extra: marker,
      });
      assert.ok(
        result._tag === "Failure" && result.failure instanceof CallFailed
      );
      assert.equal(result.failure.code, "invalid_input");
      assert.deepEqual(asked, []);
    });
  }
}
