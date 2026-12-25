// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// What a panel on screen has read stays its own when the browser collects garbage: the next draw
// shows the same read, and starts none.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { poolMode } from "../../src/contracts.ts";
import { historySync, usageAccounts } from "../../src/history-contract.ts";
import { teamForecast, teamGauges } from "../../src/team/panels-contract.ts";
import { fixtureConsole } from "../../ui/fixtures/client.ts";
import { fixtureNow } from "../../ui/fixtures/usage-rows.ts";
import { accountUsage, rangeInput } from "../../ui/src/state.ts";
import { renderModels } from "./models.ts";

/** Collects garbage, each round in a new turn: a WeakRef that was read holds on until its turn ends. */
const collect = async (rounds = 3): Promise<void> => {
  if (rounds === 0) {
    return;
  }
  await setImmediate();
  setFlagsFromString("--expose-gc");
  runInNewContext("gc()");
  await collect(rounds - 1);
};

const open = async (host: ReturnType<typeof fakeConsole>, now: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const container = await renderModels(host);
  const click = async (label: string) => {
    const button = await vi.waitFor(() => {
      const found = [...container.querySelectorAll("button")].find(
        ({ textContent }) => textContent === label
      );
      assert.ok(found, container.textContent ?? "");
      return found;
    });
    await act(async () => {
      button.click();
      await setImmediate();
    });
  };
  const reads = (id: string) =>
    host.calls.filter(({ functionId }) => functionId === id).length;
  return { click, container, reads };
};

test("a forecast on screen is not read again after a collection", async () => {
  const host = fakeConsole((id) => {
    switch (id) {
      case poolMode.id: {
        return { mode: "team" };
      }
      case teamGauges.id: {
        return { providers: [] };
      }
      case teamForecast.id: {
        return { asOf: null, enrolled: null, stages: [] };
      }
      default: {
        throw new Error("Unrelated source offline");
      }
    }
  });
  const { click, reads } = await open(host, Date.UTC(2026, 9, 1));
  await click("Show forecast");
  assert.equal(reads(teamForecast.id), 1);
  await collect();
  // Coming back to the tab reads the forecast again, once.
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await setImmediate();
  });
  assert.equal(reads(teamForecast.id), 2);
});

test("an open account drilldown is not read again after a collection", async () => {
  const host = fixtureConsole();
  const { click, container, reads } = await open(host, fixtureNow);
  await click("Accounts ▸");
  await vi.waitFor(() => {
    assert.equal(reads(usageAccounts.id), 2);
  });
  await collect();
  // Opening another lab draws the open one again, from the same pages.
  await click("Accounts ▸");
  assert.equal(container.querySelectorAll(".pool-drill-details").length, 2);
  assert.equal(reads(usageAccounts.id), 2);
});

test("a sync reads each account page again once after a collection", async () => {
  const host = fixtureConsole();
  const registry = host.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const range = rangeInput({
    from: new Date(fixtureNow - 7 * 86_400_000).toISOString(),
    to: new Date(fixtureNow).toISOString(),
  });
  const { result } = registry.get(accountUsage(range));
  registry.mount(result);
  const settled = async () =>
    await Effect.runPromise(
      AtomRegistry.getResult(registry, result, { suspendOnWaiting: true })
    );
  const reads = () =>
    host.calls.filter(({ functionId }) => functionId === usageAccounts.id)
      .length;
  await settled();
  const pages = reads();
  assert.ok(pages > 1);
  await collect();
  await host.fire(historySync.id);
  await settled();
  assert.equal(reads(), pages * 2);
});
