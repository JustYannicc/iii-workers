// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { setEnabled } from "../../src/accounts-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { renderModels } from "./models.ts";

test("the weekly estimate stays hidden during a refresh and after a failed read", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  const spent = { ...sampleList, accounts: sampleList.accounts.slice(1, 2) };
  const next = Promise.withResolvers<typeof sampleList>();
  let reads = 0;
  const host = fakeConsole(async (id) => {
    if (id === poolMode.id) {
      return { mode: "personal" };
    }
    if (id === accountsList.id) {
      reads += 1;
      return reads === 2 ? await next.promise : spent;
    }
    throw new Error("Other reads offline");
  });
  const container = await renderModels(host);
  const verdict = () =>
    container.querySelector("#enough-lab-claude")?.closest("li")?.textContent ??
    "";
  const refresh = async () => {
    await act(async () => {
      await host.fire(setEnabled.id);
    });
  };
  assert.match(verdict(), /At this week’s pace/u);
  await refresh();
  assert.match(verdict(), /Refreshing accounts/u);
  assert.doesNotMatch(
    verdict(),
    /At this week’s pace|No complete weekly reading/u
  );
  await act(async () => {
    next.reject(Object.assign(new Error("Too slow"), { code: "TIMEOUT" }));
    await Promise.resolve();
  });
  assert.match(verdict(), /Couldn’t refresh accounts/u);
  assert.doesNotMatch(verdict(), /At this week’s pace|Refreshing accounts/u);
  await refresh();
  assert.match(verdict(), /At this week’s pace/u);
});
