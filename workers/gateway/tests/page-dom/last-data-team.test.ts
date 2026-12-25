// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// The team page never shows a figure it did not just read. Some of its answers leave out a team or a
// figure on purpose, and a person can lose access between two visits, so nothing of it is kept.
import assert from "node:assert/strict";

import {
  closedWeeks,
  reportClients,
  unavailableWeek,
} from "@iii-workers/pools-tools/report";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { poolMode, teamUsage } from "../../src/contracts.ts";
import {
  teamClaudeWeeks,
  teamForecast,
  teamGauges,
  teamHealth,
  teamLiveLimits,
  teamPlanningStatus,
  teamPool,
  teamTools,
} from "../../src/team/panels-contract.ts";
import { modelsTab } from "./models.ts";

const now = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;

const usage = {
  from: 0,
  pool: { tokens: 987_654 },
  state: "complete",
  teams: [],
  to: 1,
  tokensPerPersonPerDay: null,
};

/** A read of the team page, its answer, and what the page shows of it. */
interface Read {
  readonly answer: Schema.Json;
  readonly figure: RegExp;
  readonly id: string;
}
const reads: readonly Read[] = [
  {
    id: teamClaudeWeeks.id,
    answer: {
      expiresAt: now + 60_000,
      groups: [{ accounts: 2, alternative: "sonnet", blocked: "opus" }],
      incomplete: false,
      resets: [{ accounts: 2, at: now + HOUR, family: "opus" }],
    },
    figure: /2 accounts are out of Opus/u,
  },
  {
    id: teamGauges.id,
    answer: {
      providers: [
        {
          additional: 0,
          additionalAtZero: 0,
          bindingAt: null,
          bound: "weekly",
          distancePoints: 17,
          expiresAt: now + 60_000,
          observedAt: now,
          provider: "codex",
          relation: "above",
          reservePercent: 20,
          sparePercent: 37,
          state: "limited",
          weeks: 2,
          window: "week",
        },
      ],
    },
    figure: /37%/u,
  },
  {
    id: teamHealth.id,
    answer: {
      asOf: now,
      incidents: [],
      providers: [
        {
          deficit: null,
          exactAt: null,
          exhaustionAt: null,
          healthy: 3,
          level: "ok",
          nextResetAt: now + HOUR,
          paid: 4,
          provider: "claude",
          unit: null,
        },
      ],
    },
    figure: /3 of 4 healthy/u,
  },
  {
    id: teamLiveLimits.id,
    answer: {
      asOf: now,
      // The contract's own quarter hour.
      expiresAt: now + HOUR / 4,
      reservePercent: 45,
      rows: [
        {
          cadence: "quarter",
          measured: 1,
          name: "Weekly",
          provider: "claude",
          total: 1,
          upper: 50,
          without: 0,
        },
      ],
    },
    figure: /40–50% left/u,
  },
  {
    id: teamPlanningStatus.id,
    answer: { expiresAt: now + 60_000, storage: true, timing: 21 },
    figure: /21 s of Watch/u,
  },
  {
    id: teamPool.id,
    answer: { protocol: 1, ready: false, reason: "stopped" },
    figure: /stopped/iu,
  },
  {
    id: teamTools.id,
    answer: {
      clients: [...reportClients],
      weeks: closedWeeks(now).map((week, at) => ({
        ...unavailableWeek(week),
        ...(at === 0 && {
          actions: [
            {
              action: "unknown",
              connector: "unknown",
              count: 1234,
              failures: null,
            },
          ],
          count: 1234,
          recognized: 0,
        }),
      })),
    },
    figure: /1,234/u,
  },
  {
    id: teamUsage.id,
    answer: {
      current: usage,
      previous: usage,
      unequalExposure: false,
      zone: "UTC",
    },
    figure: /988k|987,654|987\.7/iu,
  },
];
const FORECAST = { asOf: null, enrolled: null, maxAdded: 8, stages: [] };

const showForecast = async (container: HTMLElement) => {
  const button = [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Show forecast"
  );
  assert.ok(button);
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(0);
  });
};

test("a team page left and opened again shows no figure until each is read again", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
  let held = false;
  const host = fakeConsole(async (id) => {
    if (id === poolMode.id) {
      return { mode: "team" };
    }
    if (held) {
      return await Effect.runPromise(Effect.never);
    }
    return id === teamForecast.id
      ? FORECAST
      : reads.find((read) => read.id === id)?.answer;
  });
  const { open } = modelsTab(host);
  const visit = async () => {
    const page = await open();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return page;
  };
  const first = await visit();
  for (const { figure, id } of reads) {
    assert.match(first.container.textContent, figure, id);
  }
  await showForecast(first.container);
  const planned = /up to 8 additional people/u;
  assert.match(first.container.textContent, planned);
  first.leave();

  held = true;
  const asked = host.calls.length;
  const back = await visit();
  await showForecast(back.container);
  for (const { figure, id } of reads) {
    assert.doesNotMatch(back.container.textContent, figure, id);
    assert.ok(
      host.calls.slice(asked).some(({ functionId }) => functionId === id),
      id
    );
  }
  assert.doesNotMatch(back.container.textContent, planned);
});
