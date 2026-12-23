// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { setEnabled } from "../../src/accounts-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { pollVisible } from "../../ui/src/pool/visible.ts";
import { renderModels } from "./models.ts";

test("weekly gauges never reuse an old account list while an update is pending or failed", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  let reads = 0;
  const next = Promise.withResolvers<typeof sampleList>();
  const host = fakeConsole(async (id) => {
    if (id === poolMode.id) {
      return { mode: "personal" };
    }
    if (id === accountsList.id) {
      reads += 1;
      return reads === 2 ? await next.promise : sampleList;
    }
    throw new Error("Other reads offline");
  });
  const container = await renderModels(host);
  const meter = () => container.querySelector("[data-weekly-gauges] meter");
  assert.ok(meter());
  await act(async () => {
    await host.fire(setEnabled.id);
  });
  assert.equal(reads, 2);
  assert.ok(meter() === null);
  await act(async () => {
    next.reject(new Error("Cannot refresh"));
    await Promise.resolve();
  });
  assert.ok(meter() === null);
  assert.ok(container.querySelector("#gateway-accounts-heading"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  assert.equal(reads, 3);
  assert.ok(meter());
  assert.ok(
    !host.calls.some((call) => call.functionId.startsWith("gateway::team::"))
  );
});

test("the visible page refreshes the dial once per minute and drops expired speed", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  const [account] = sampleList.accounts;
  assert.ok(account);
  let reads = 0;
  const host = fakeConsole((id) => {
    if (id === poolMode.id) {
      return { mode: "personal" };
    }
    if (id === accountsList.id) {
      reads += 1;
      return {
        ...sampleList,
        accounts: [account],
        learningSpeed: reads === 1 ? ["claude"] : [],
        speeds:
          reads === 2
            ? [
                {
                  kind: "claude",
                  window: "session",
                  multiple: 4,
                  percent: 8,
                  expiresAt: SAMPLE_NOW + 110_000,
                  until: SAMPLE_NOW + 600_000,
                },
              ]
            : [],
      };
    }
    throw new Error("Other reads offline");
  });
  const container = await renderModels(host);
  const weekly = () => container.querySelector("[data-weekly-gauges]");
  const percent = () => weekly()?.querySelector("meter")?.getAttribute("value");
  assert.equal(percent(), "51");
  assert.match(
    weekly()?.querySelector("[popover]")?.textContent ?? "",
    /Learning the usual speed/u
  );
  assert.doesNotMatch(
    weekly()?.querySelector(".pool-gauge-status")?.textContent ?? "",
    /Learning/u
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  assert.equal(reads, 2);
  assert.equal(percent(), "8");
  assert.doesNotMatch(weekly()?.textContent ?? "", /Learning the usual speed/u);
  assert.match(weekly()?.textContent ?? "", /4× faster than usual/u);
  assert.match(weekly()?.textContent ?? "", /recent active hours/u);
  assert.match(weekly()?.textContent ?? "", /Window5-hour/u);
  assert.match(weekly()?.textContent ?? "", /Weekly share left51%/u);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50_000);
  });
  assert.equal(reads, 2);
  assert.equal(percent(), "51");
  assert.doesNotMatch(weekly()?.textContent ?? "", /faster/u);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  assert.equal(reads, 3);
});

test("a hidden document does not poll for accounts", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const hidden = document.implementation.createHTMLDocument();
    assert.ok(hidden.hidden);
    let reads = 0;
    const stop = pollVisible(hidden, () => {
      reads += 1;
    });
    hidden.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60_000);
    stop();
    assert.equal(reads, 0);
  } finally {
    vi.useRealTimers();
  }
});

test("a settings change moves the weekly reserve and the warning together", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  let weeklyReservePercent: number | undefined;
  const host = fakeConsole((id) => {
    if (id === poolMode.id) {
      return { mode: "personal" };
    }
    if (id === accountsList.id) {
      return weeklyReservePercent === undefined
        ? sampleList
        : { ...sampleList, weeklyReservePercent };
    }
    throw new Error("Other reads offline");
  });
  const container = await renderModels(host);
  const card = () => {
    const element = [...container.querySelectorAll(".pool-gauge")].find(
      (item) => item.querySelector("h3")?.textContent === "Codex"
    );
    assert.ok(element);
    return element;
  };
  const status = () => card().querySelector(".pool-gauge-status")?.textContent;
  const verdict = () =>
    container.querySelector("#enough-lab-codex")?.closest("li")?.textContent ??
    "";
  assert.equal(status(), "Above reserve");
  assert.ok(
    card().querySelector(
      'a[href="#/configuration/workers/gateway/weeklyReservePercent"]'
    )
  );
  assert.match(card().textContent ?? "", /10%/u);
  const change = async (value: number) => {
    weeklyReservePercent = value;
    await act(async () => {
      await host.fire("gateway::on-config-change");
      // A second change within a second is read when that second is over.
      await vi.advanceTimersByTimeAsync(1000);
    });
    assert.equal(card().querySelector("meter")?.getAttribute("value"), "18");
    assert.equal(
      card().querySelector('[data-zone="warn"]') !== null,
      value !== 0
    );
    assert.equal(
      card().querySelector(".pool-gauge-notch") !== null,
      value !== 0
    );
    assert.ok(card().textContent?.includes(`${value}%`));
    assert.equal(status(), value === 0 ? "Quota left" : "Running low");
    assert.equal(verdict().includes("Running low"), value !== 0);
  };
  await change(25);
  await change(18);
  await change(0);
});
