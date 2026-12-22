// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { setEnabled } from "../../src/accounts-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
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
    await host.fire(setEnabled.id);
  });
  assert.ok(meter());
  assert.ok(
    !host.calls.some((call) => call.functionId.startsWith("gateway::team::"))
  );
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
