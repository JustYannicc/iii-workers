// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// The Models page left and opened again in one tab: its last figures are there at once, with their
// age, and nothing acts on them until this visit's answer is there.
import assert from "node:assert/strict";

import { typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test } from "vitest";

import { balanceExplain } from "../../src/balance-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import { usageOverview } from "../../src/history-contract.ts";
import { resetsList } from "../../src/resets-contract.ts";
import { fixtureApi } from "../../ui/fixtures/client.ts";
import { code, engine, settle } from "./returning.ts";

/** What its row is called: never the email, which stays covered. */
const AMBER_ROW = "account-1 (fixtur)";
const ACTS = ["Turn off", "Remove", "Sign in again", "Use one"];
const every = (locks: readonly boolean[], locked: boolean) =>
  locks.length > 0 && locks.every((lock) => lock === locked);

/** One visit that read everything, and left. */
const visited = async (...given: Parameters<typeof engine>) => {
  const tab = engine(...given);
  const first = await tab.visit();
  assert.match(first.row(AMBER_ROW), /58% left/u);
  assert.match(first.usage(), /By lab/u);
  first.leave();
  return tab;
};

test("coming back waits for the mode, shows every last figure at once, and then this visit's", async () => {
  const { answersAgain, hold, visit } = await visited();
  await settle(5 * 60_000);
  hold();
  hold([poolMode]);
  const unsure = await visit();
  assert.equal(unsure.row(AMBER_ROW), "");
  assert.equal(unsure.usage(), "");
  unsure.leave();

  answersAgain([poolMode]);
  const back = await visit();
  assert.match(
    back.row(AMBER_ROW),
    /58% left.*2 resets · each refills the weekly limit/su
  );
  assert.ok(back.dials());
  assert.match(back.text(), /Left right now/u);
  assert.match(back.text(), /Where new conversations go.*33%/su);
  assert.match(back.usage(), /By lab/u);
  // The account figures' age is when they were measured, two minutes before the first visit.
  assert.match(back.text(), /Updated 7m ago · Updating…/u);
  assert.match(back.text(), /Read 5 min ago · Updating…/u);
  for (const name of ACTS) {
    assert.ok(every(back.locked(name), true), name);
  }

  answersAgain();
  back.leave();
  const fresh = await visit();
  assert.doesNotMatch(fresh.text(), /Updating…|Read 5 min ago/u);
  for (const name of ACTS) {
    assert.ok(every(fresh.locked(name), false), name);
  }
});

test("a read again within a visit locks no account button, whether it is under way or failed", async () => {
  const { hold, visit } = engine();
  const page = await visit();
  hold([accountsList]);
  await settle(60_000);
  assert.match(page.text(), /Updating…/u);
  assert.ok(every(page.locked("Turn off"), false));
  page.leave();
  const next = engine();
  const again = await next.visit();
  next.answers(accountsList, code("TIMEOUT"));
  await settle(60_000);
  assert.match(again.text(), /Updated \dm ago · Couldn't update · Try again/u);
  assert.ok(every(again.locked("Turn off"), false));
});

for (const [name, read, figure] of [
  ["accounts", accountsList, /58% left/u],
  ["shares", balanceExplain, /Worked out/u],
  ["limit resets", resetsList, /2 resets · each refills the weekly limit/u],
  ["usage", usageOverview, /By lab/u],
] as const) {
  test(`the last ${name} stay when no answer can be had, and go for good once refused`, async () => {
    const { answers, hold, visit } = await visited();
    answers(read, code("TIMEOUT"));
    const away = await visit();
    assert.match(away.text(), figure);
    assert.match(away.text(), /Couldn't update|Couldn’t read them again/u);
    away.leave();
    answers(read, code("invocation_failed"));
    const refused = await visit();
    assert.doesNotMatch(refused.text(), figure);
    refused.leave();
    hold();
    const later = await visit();
    assert.doesNotMatch(later.text(), figure);
  });
}

test("a weight from the last visit's accounts is not shown among shares read just now", async () => {
  const { answers, hold, visit } = await visited();
  const { instance, vendors } = await fixtureApi().explain();
  answers(balanceExplain, () => ({
    instance,
    vendors: vendors.map((vendor) => ({
      ...vendor,
      accounts: vendor.accounts.map((account) => ({
        ...account,
        proxyWeight: 7,
      })),
    })),
  }));
  hold([accountsList]);
  const back = await visit();
  assert.match(back.text(), /weight 7/u);
  assert.doesNotMatch(back.text(), /weight 1/u);
});

test("a failed read of the accounts keeps one age line and every button locked", async () => {
  const { answers, visit } = await visited();
  await settle(60_000);
  answers(accountsList, () => {
    throw typedFailure(accountsList.id, {
      _tag: "InstanceUnreachable",
      instance: "fixture",
      reason: "ECONNREFUSED",
    });
  });
  const back = await visit();
  assert.equal(back.text().match(/Updated \d+m ago/gu)?.length, 1);
  assert.match(back.text(), /Updated 3m ago/u);
  assert.match(back.text(), /Couldn't update · Try again/u);
  assert.ok(back.dials());
  assert.ok(every(back.locked("Remove"), true));
});

test("changed settings clear everything, with the page closed and with old figures on it", async () => {
  const closed = await visited();
  closed.hold();
  // The closed page's own observers end half a second after it.
  await settle(1000);
  await closed.host.fire("gateway::on-config-change");
  const nothing = await closed.visit();
  assert.equal(nothing.row(AMBER_ROW) + nothing.usage(), "");
  nothing.leave();

  const shown = await visited();
  shown.hold();
  const back = await shown.visit();
  assert.match(back.row(AMBER_ROW), /58% left/u);
  await act(async () => {
    await shown.host.fire("gateway::on-config-change");
  });
  await settle();
  assert.equal(back.row(AMBER_ROW) + back.usage(), "");
});

test("an hour after the page closed nothing of it is left", async () => {
  const { hold, visit } = await visited();
  hold();
  await settle(61 * 60_000);
  const back = await visit();
  assert.equal(back.row(AMBER_ROW) + back.usage(), "");
});
