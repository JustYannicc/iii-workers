// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { setEnabled } from "../../src/accounts-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { whenText } from "../../ui/src/format.ts";
import { renderModels } from "./models.ts";

test("a weekly estimate clears while the account list refreshes and after a failed read", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  const empty = sampleList.accounts.find((a) => a.label === "claude-spare");
  assert.ok(empty);
  const list = { ...sampleList, accounts: [empty] };
  const next = Promise.withResolvers<typeof list>();
  let reads = 0;
  const host = fakeConsole(async (id) => {
    if (id === poolMode.id) {
      return { mode: "personal" };
    }
    if (id === accountsList.id) {
      reads += 1;
      return reads === 2 ? await next.promise : list;
    }
    throw new Error("Other reads offline");
  });
  const container = await renderModels(host);
  const verdict = () =>
    container.querySelector(".pool-verdict-content")?.textContent ?? "";
  const ticks = () => container.querySelectorAll(".pool-gauge-tick").length;
  assert.equal(ticks(), 4);
  assert.match(verdict(), /Tight.*about 1 more account until/u);
  await act(async () => {
    await host.fire(setEnabled.id);
  });
  assert.doesNotMatch(verdict(), /more account/u);
  assert.equal(ticks(), 0);
  await act(async () => {
    next.reject(new Error("Cannot refresh"));
    await Promise.resolve();
  });
  assert.doesNotMatch(verdict(), /more account/u);
  assert.equal(ticks(), 0);
  await act(async () => {
    await host.fire(setEnabled.id);
    // A second change within a second is read when that second is over.
    await vi.advanceTimersByTimeAsync(1000);
  });
  assert.match(verdict(), /about 1 more account until/u);
  assert.equal(ticks(), 4);
});

const day = 86_400_000;

const renderWeek = async (count: number, until: number, mixed = false) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  const account = sampleList.accounts.find((a) => a.kind === "codex");
  assert.ok(account);
  const accounts = Array.from({ length: count }, (_, i) => ({
    ...account,
    index: String(i),
    email: `example-${i}@example.com`,
    plan: mixed && i === 0 ? "plus" : "pro",
    limits: {
      observedAt: new Date(SAMPLE_NOW).toISOString(),
      signals: {},
      windows: [
        {
          name: "secondary",
          windowMinutes: 10_080,
          usedPercent: 100,
          leftPercent: 0,
          resetsAt: new Date(until).toISOString(),
        },
      ],
    },
  }));
  const host = fakeConsole((id) => {
    if (id === poolMode.id) {
      return { mode: "personal" };
    }
    if (id === accountsList.id) {
      return {
        ...sampleList,
        accounts,
        speeds: [
          {
            kind: "codex",
            window: "session",
            multiple: 3,
            percent: 0,
            expiresAt: SAMPLE_NOW + 60_000,
            until: SAMPLE_NOW + 600_000,
          },
        ],
      };
    }
    throw new Error("Other reads offline");
  });
  return await renderModels(host);
};

test.each([
  [1, 1],
  [10, 4],
  [12, 5],
] as const)(
  "%i empty accounts put the same estimate on the dial and in the verdict",
  async (count, expected) => {
    const until = SAMPLE_NOW + 2 * day;
    const container = await renderWeek(count, until);
    const card = container.querySelector(".pool-gauge");
    assert.ok(card);
    const ticks = card.querySelectorAll(".pool-gauge-tick");
    assert.equal(ticks.length, 4);
    assert.equal(
      card.querySelector(".pool-gauge-needle")?.getAttribute("transform"),
      ticks[Math.min(expected, 4) - 1]?.getAttribute("transform")
    );
    assert.equal(
      card.querySelector(".pool-gauge-overflow") !== null,
      expected > 4
    );
    const value = `${expected} more ${expected === 1 ? "account" : "accounts"}`;
    const status = `to last until ${whenText(until)}`;
    assert.equal(card.querySelector(".pool-gauge-value")?.textContent, value);
    assert.equal(card.querySelectorAll(".pool-gauge-status").length, 1);
    assert.doesNotMatch(card.textContent ?? "", /faster than usual/u);
    assert.equal(card.querySelector(".pool-gauge-status")?.textContent, status);
    assert.equal(
      card.querySelector("meter")?.getAttribute("aria-valuetext"),
      `${value}. ${status}`
    );
    assert.match(
      card.querySelector("[popover]")?.textContent ?? "",
      /At this week’s pace, .* or more/u
    );
    assert.ok(
      container
        .querySelector(".pool-verdict-content")
        ?.textContent?.includes(`about ${value} until ${whenText(until)}`) ===
        true
    );
  }
);

test("different plans leave an empty dial at zero without ticks", async () => {
  const container = await renderWeek(2, SAMPLE_NOW + 2 * day, true);
  assert.equal(
    container.querySelector(".pool-gauge-value")?.textContent,
    "Empty"
  );
  assert.equal(container.querySelector(".pool-gauge-tick"), null);
  assert.equal(
    container.querySelector(".pool-gauge-needle")?.getAttribute("transform"),
    "rotate(-45 76 76)"
  );
  assert.match(
    container.querySelector(".pool-verdict-content")?.textContent ?? "",
    /Plans differ/u
  );
});

test("a reset between clock ticks clears the count and scale", async () => {
  const container = await renderWeek(1, SAMPLE_NOW + 5000);
  const dial = () => container.querySelector("[data-weekly-gauges]");
  assert.ok(dial()?.querySelector(".pool-gauge-tick"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  assert.equal(dial()?.querySelector(".pool-gauge-tick"), null);
  assert.doesNotMatch(dial()?.textContent ?? "", /more account/u);
});
