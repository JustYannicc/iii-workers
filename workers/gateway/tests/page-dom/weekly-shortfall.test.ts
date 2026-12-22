// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { setEnabled } from "../../src/accounts-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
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
  assert.match(verdict(), /Tight.*about 1 more account until/u);
  await act(async () => {
    await host.fire(setEnabled.id);
  });
  assert.doesNotMatch(verdict(), /more account/u);
  await act(async () => {
    next.reject(new Error("Cannot refresh"));
    await Promise.resolve();
  });
  assert.doesNotMatch(verdict(), /more account/u);
  await act(async () => {
    await host.fire(setEnabled.id);
  });
  assert.match(verdict(), /about 1 more account until/u);
});
