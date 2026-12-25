// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// The usage history of the Models page on return: the last whole reading at once, never a mix of two
// readings, and nothing once a part of it was refused or the history changed.
import assert from "node:assert/strict";

import { typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test } from "vitest";

import {
  historyStatus,
  historySync,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../../src/history-contract.ts";
import { historyReads } from "../../src/usage/history-read.ts";
import { statusFixture } from "../../ui/fixtures/usage.ts";
import { code, engine, settle, waits } from "./returning.ts";

/** What its row is called: never the email, which stays covered. */
const AMBER_ROW = "account-1 (fixtur)";

/** One visit that read the whole history, and left. */
const usageSeen = async () => {
  const tab = engine();
  const first = await tab.visit();
  assert.match(first.usage(), /By lab/u);
  first.leave();
  return tab;
};

test("usage history that failed in the worker's own words is always cleared", async () => {
  const { answers, visit } = await usageSeen();
  answers(usageForecast, () => {
    throw typedFailure(usageForecast.id, {
      _tag: "HistoryReadFailure",
      message: "TIMEOUT",
    });
  });
  // The other parts are not waited for: the last figures go with the first refusal.
  answers(usageOverview, waits);
  const back = await visit();
  assert.equal(back.usage(), "");
});

test("usage is remembered as a whole: a part read since is never mixed in", async () => {
  const { answers, answersAgain, hold, visit } = await usageSeen();
  hold([usageOverview]);
  answers(historyStatus, () => ({
    ...statusFixture(),
    timezone: "Asia/Tokyo",
  }));
  const back = await visit();
  const before = back.usage();
  assert.match(before, /By lab/u);
  assert.match(back.text(), /Read just now · Updating…/u);
  back.leave();
  // Nothing of the visit that never got its whole was kept.
  hold();
  const third = await visit();
  assert.equal(third.usage(), before);
  third.leave();
  answersAgain();
  const fresh = await visit();
  assert.doesNotMatch(fresh.text(), /Read just now/u);
});

test("another range's figures do not come back under the first range", async () => {
  const { hold, visit } = engine();
  const first = await visit();
  const ninety = first.usage();
  await first.press("7 days");
  await settle();
  assert.notEqual(first.usage(), ninety);
  first.leave();
  hold();
  const back = await visit();
  assert.equal(back.usage(), ninety);
});

test("a history source that is gone brings no old figures back, and is said with its age", async () => {
  const { answers, hold, visit } = await usageSeen();
  const input = { pricesUrl: "", source: "", timeZone: "UTC" };
  const window = { from: 0, to: 1 };
  answers(historyStatus, () => historyReads.status(null, input));
  answers(usageOverview, () => historyReads.overview(null, input, window));
  answers(usageForecast, () => historyReads.forecast(null, input, window));
  const gone = await visit();
  assert.match(gone.text(), /No usage history is set up/u);
  assert.equal(gone.usage(), "");
  assert.doesNotMatch(gone.text(), /Read .* ago|Read just now/u);
  gone.leave();
  await settle(5 * 60_000);
  hold();
  const back = await visit();
  assert.match(back.text(), /No usage history is set up/u);
  assert.match(back.text(), /Read 5 min ago · Updating…/u);
  assert.equal(back.usage(), "");
});

test("the usage of single accounts is read again on every visit", async () => {
  const { hold, visit } = engine();
  const first = await visit();
  await first.press("Accounts ▸");
  await settle();
  const drill = (page: typeof first) =>
    page.container.querySelector(".pool-drill-details")?.textContent ?? "";
  assert.match(drill(first), /amber|account-1/u);
  first.leave();
  hold([usageAccounts]);
  const back = await visit();
  await back.press("Accounts ▸");
  await settle();
  assert.doesNotMatch(drill(back), /amber|account-1/u);
});

test("a history sync drops the usage and leaves the accounts", async () => {
  const { hold, host, visit } = engine();
  const first = await visit();
  hold();
  await act(async () => {
    await host.fire(historySync.id);
  });
  first.leave();
  const back = await visit();
  assert.equal(back.usage(), "");
  assert.match(back.row(AMBER_ROW), /58% left/u);
});

test("a refused history takes the figures of every range away, not only the one on screen", async () => {
  const { answers, hold, visit } = engine();
  const first = await visit();
  await first.press("7 days");
  await settle();
  first.leave();
  answers(usageOverview, () => {
    throw typedFailure(usageOverview.id, {
      _tag: "HistoryReadFailure",
      message: "no longer allowed",
    });
  });
  const refused = await visit();
  assert.equal(refused.usage(), "");
  refused.leave();
  hold();
  const back = await visit();
  await back.press("7 days");
  await settle();
  assert.equal(back.usage(), "");
});

test("models that are refused take the history away at once, for the next visit too", async () => {
  const { answers, hold, visit } = engine();
  const page = await visit();
  assert.match(page.usage(), /By lab/u);
  // The rest is read again after the refusal, and never answers.
  hold([historyStatus, usageOverview, usageForecast]);
  answers(usageSeries, () => {
    throw typedFailure(usageSeries.id, {
      _tag: "HistoryReadFailure",
      message: "no longer allowed",
    });
  });
  await page.press("Model");
  await settle();
  assert.equal(page.usage(), "");
  page.leave();
  hold();
  const back = await visit();
  assert.equal(back.usage(), "");
});

test("changed settings take away also what a reading that lacked a part had shown", async () => {
  const { answers, hold, host, visit } = engine();
  answers(usageForecast, code("TIMEOUT"));
  const page = await visit();
  await settle();
  assert.match(page.usage(), /By lab/u);
  hold();
  await act(async () => {
    await host.fire("gateway::on-config-change");
  });
  await settle();
  assert.equal(page.usage(), "");
});
