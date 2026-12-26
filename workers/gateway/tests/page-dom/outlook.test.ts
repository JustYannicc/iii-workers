// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// The forecast on the page itself: read with it, again after each reading, and never kept.
import assert from "node:assert/strict";

import type * as Schema from "effect/Schema";
import { act } from "react";
import { test } from "vitest";

import {
  removeAccount,
  setEnabled,
  signInFinish,
  signInStatus,
} from "../../src/accounts-contract.ts";
import { capacityRunway, capacitySample } from "../../src/capacity-contract.ts";
import { usageForecast } from "../../src/history-contract.ts";
import { resetUse } from "../../src/resets-contract.ts";
import { fixtureNow, stamp } from "../../ui/fixtures/usage-rows.ts";
import { code, engine, settle, waits } from "./returning.ts";

const HOUR = 3_600_000;
const says =
  (hours: number, readAt = fixtureNow) =>
  () => ({
    calculatedAt: stamp(),
    instance: "fixture",
    kinds: [
      {
        accounts: [],
        kind: "codex",
        leftPercent: 100,
        outlook: {
          from: new Date(fixtureNow + hours * HOUR).toISOString(),
          paces: [3, 24, 168],
          status: "runs-out" as const,
          to: new Date(fixtureNow + (hours + 5) * HOUR).toISOString(),
          unread: 0,
          validUntil: new Date(readAt + HOUR / 3).toISOString(),
        },
        paceHours: 3,
        samples: 9,
        status: "runs-dry" as const,
      },
    ],
    readAt: new Date(readAt).toISOString(),
  });

test("the row says between when and when, and follows the next reading", async () => {
  const { answers, host, visit } = engine();
  answers(capacityRunway, says(10));
  const page = await visit();
  assert.match(page.text(), /Running out/u);
  const [first] = /Expected to run out between .{40}/u.exec(page.text()) ?? [];
  assert.ok(first !== undefined);
  answers(capacityRunway, says(20));
  await act(async () => {
    await host.fire(capacitySample.id);
  });
  await settle();
  assert.match(page.text(), /Expected to run out between/u);
  assert.ok(!page.text().includes(first));
});

test("an earlier visit's forecast is not shown again, and a failed read leaves the rest", async () => {
  const { answers, visit } = engine();
  answers(capacityRunway, says(10));
  const first = await visit();
  assert.match(first.text(), /Running out/u);
  first.leave();
  answers(capacityRunway, waits);
  const back = await visit();
  assert.doesNotMatch(back.text(), /Running out/u);
  back.leave();
  answers(capacityRunway, code("TIMEOUT"));
  const failed = await visit();
  assert.doesNotMatch(failed.text(), /Running out/u);
  assert.equal(failed.dials(), true);
});

const RUNNING_OUT = /Running out/u;

test.for([
  [setEnabled.id, { enabled: false, index: "one" }],
  [removeAccount.id, { index: "one", removed: true }],
  [resetUse.id, { outcome: "reset", provider: "codex" }],
  [signInFinish.id, { status: "ok" }],
  [signInStatus.id, { status: "ok" }],
] as const)(
  "after %s %o the page asks again, and shows what the gateway still says",
  async ([id, output]) => {
    const { answers, host, visit } = engine();
    answers(capacityRunway, says(10));
    const page = await visit();
    // From now on the gateway gives no forecast: it waits for the next reading.
    answers(capacityRunway, () => ({
      calculatedAt: stamp(),
      instance: "fixture",
      kinds: [],
    }));
    await act(async () => {
      await host.fire(id, output);
    });
    await settle();
    assert.doesNotMatch(page.text(), RUNNING_OUT);
  }
);

test("without another reading an open page lets the forecast go", async () => {
  const { answers, visit } = engine();
  answers(capacityRunway, says(10));
  const page = await visit();
  assert.match(page.text(), RUNNING_OUT);
  await settle(21 * 60_000);
  assert.doesNotMatch(page.text(), RUNNING_OUT);
});

const answer = (kinds: Schema.Json) => () => ({
  calculatedAt: stamp(),
  instance: "fixture",
  kinds,
});

test("a gateway that knows too little yet says what it needs", async () => {
  const { answers, host, visit } = engine();
  // A personal gateway's history has no forecast of its own, connected or not.
  answers(usageForecast, () => ({
    capacity: null,
    forecasts: {
      basis: "recorded-usage",
      calculatedAt: stamp(),
      series: [],
      timezone: "UTC",
      warnings: [],
    },
  }));
  answers(capacityRunway, answer([]));
  const page = await visit();
  assert.match(page.text(), /No forecast.*There are too few readings yet\./u);
  answers(
    capacityRunway,
    answer([
      {
        accounts: [],
        kind: "codex",
        leftPercent: 100,
        noOutlook: "account-changed",
        paceHours: 3,
        samples: 9,
        status: "lasts",
      },
    ])
  );
  await act(async () => {
    await host.fire(capacitySample.id);
  });
  await settle();
  assert.match(page.text(), /An account changed since the last reading\./u);
});
