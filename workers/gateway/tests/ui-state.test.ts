import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { consoleClient } from "iii-effect-ui";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import {
  setEnabled,
  signInCancel,
  signInStart,
  signInStatus,
} from "../src/accounts-contract.ts";
import { balanceRun } from "../src/balance-contract.ts";
import { accountsList } from "../src/contracts.ts";
import {
  historyStatus,
  historySync,
  usageAccounts,
  usageOverview,
  usageSeries,
} from "../src/history-contract.ts";
import { fixtureConsole } from "../ui/fixtures/client.ts";
import { fixtureNow } from "../ui/fixtures/usage-rows.ts";
import { whenText } from "../ui/src/format.ts";
import { formatBucketDay } from "../ui/src/pool/summary-format.ts";
import * as State from "../ui/src/state.ts";

const read = async <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Parameters<typeof AtomRegistry.getResult<A, E>>[1]
) =>
  await Effect.runPromise(
    AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true })
  );

const summary = async (registry: AtomRegistry.AtomRegistry) => {
  const answer = await Effect.runPromise(
    AtomRegistry.toStream(registry, State.usage).pipe(
      Stream.filter((view) => !view.updating),
      Stream.runHead
    )
  );
  const { state } = Option.getOrThrow(answer);
  assert.ok(state);
  return state;
};

test("the page reads accounts and balance and refreshes them after a write and a balance run", async (context) => {
  const console = fixtureConsole();
  const registry = console.registry();
  context.onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(State.accounts);
  registry.mount(State.balance);
  const initial = await read(registry, State.accounts);
  const [account] = initial.accounts;
  assert.equal(account?.enabled, true);
  const initialBalance = await read(registry, State.balance);
  assert.ok(initialBalance.vendors.length > 0);
  const change = State.accountWrite(account.index);
  registry.mount(change);
  registry.set(change, { kind: "toggle", enabled: false });
  await read(registry, change);
  const updated = await read(registry, State.accounts);
  assert.equal(
    updated.accounts.find(({ index }) => index === account.index)?.enabled,
    false
  );
  await console.fire(balanceRun.id);
  await read(registry, State.balance);
  assert.equal(
    console.calls.filter(({ functionId }) => functionId === balanceRun.id)
      .length,
    0
  );
  assert.equal(
    console.calls.filter(
      ({ functionId }) => functionId === "gateway::balance::explain"
    ).length,
    2
  );
});

test("account writes expose typed failures and still re-read the list", async (context) => {
  const fixture = fixtureConsole();
  const console = fakeConsole(async (id, payload) => {
    if (id === setEnabled.id) {
      throw typedFailure(id, {
        _tag: "AccountNotFound",
        instance: "fixture",
        index: "gone",
      });
    }
    return await fixture.iii.call(
      id,
      Schema.decodeUnknownSync(accountsList.input)(payload)
    );
  });
  const registry = console.registry();
  context.onTestFinished(() => {
    registry.dispose();
  });
  const change = State.accountWrite("gone");
  registry.mount(change);
  registry.set(change, { kind: "toggle", enabled: false });
  const error = await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, change, { suspendOnWaiting: true })
    )
  );
  assert.equal(error._tag, "AccountNotFound");
  assert.ok(
    console.calls.some(({ functionId }) => functionId === accountsList.id)
  );
});

test("history refreshes after sync, follows the worker calendar, and loads models when chosen", async (context) => {
  const fixture = fixtureConsole();
  const timeZone = "America/New_York";
  let rows = 0;
  const console = fakeConsole(async (id, payload) => {
    if (id === historyStatus.id) {
      const status = await fixture.iii.call<typeof historyStatus.output.Type>(
        id,
        {}
      );
      return { ...status, rows, timezone: timeZone };
    }
    return await fixture.iii.call(
      id,
      id === usageOverview.id || id === usageSeries.id
        ? Schema.decodeUnknownSync(usageOverview.input)(payload)
        : Schema.decodeUnknownSync(
            Schema.Record(Schema.String, Schema.Unknown)
          )(payload)
    );
  });
  const registry = console.registry();
  context.onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(State.usage);
  registry.set(State.clock, { read: () => Date.parse("2026-11-03T10:00:00Z") });
  registry.set(State.range, { kind: "days", days: 7 });
  const initial = await summary(registry);
  assert.ok(initial.status.ok);
  assert.equal(initial.status.value.rows, 0);
  assert.equal(initial.bounds.from, "2026-10-28T04:00:00.000Z");
  assert.equal(initial.bounds.timeZone, timeZone);
  assert.equal(
    console.calls.some(({ functionId }) => functionId === usageSeries.id),
    false
  );
  rows = 123;
  await console.fire(historySync.id);
  const updated = await summary(registry);
  assert.ok(updated.status.ok);
  assert.equal(updated.status.value.rows, 123);
  registry.set(State.breakdown, "model");
  const models = await summary(registry);
  assert.ok(models.summary.ok);
  assert.ok(models.summary.value.models);
});

test("a failed usage read can be retried and paginated accounts are merged", async (context) => {
  const console = fixtureConsole({ fail: true });
  const registry = console.registry();
  context.onTestFinished(() => {
    registry.dispose();
  });
  registry.set(State.clock, { read: () => fixtureNow });
  registry.mount(State.usage);
  const first = await summary(registry);
  assert.deepEqual(first.summary, {
    ok: false,
    message: "Couldn't read usage history.",
  });
  registry.set(State.retryUsage, undefined);
  const state = await summary(registry);
  assert.ok(state.summary.ok);
  const { result, retry } = registry.get(
    State.accountUsage(State.rangeInput(state.bounds))
  );
  registry.mount(result);
  const page = await read(registry, result);
  assert.equal(page.groups.length, 8);
  assert.equal(page.truncated, false);
  const pagesRead = () =>
    console.calls.filter(({ functionId }) => functionId === usageAccounts.id)
      .length;
  assert.equal(pagesRead(), 2);
  registry.set(retry, 1);
  await read(registry, result);
  assert.equal(pagesRead(), 4);
});

test("empty history gives no usage in the model breakdown", async (context) => {
  const registry = fixtureConsole({ empty: true }).registry();
  context.onTestFinished(() => {
    registry.dispose();
  });
  registry.set(State.clock, { read: () => fixtureNow });
  registry.set(State.breakdown, "model");
  registry.mount(State.usage);
  const state = await summary(registry);
  assert.ok(state.status.ok && state.summary.ok);
  assert.equal(state.status.value.rows, 0);
  assert.equal(state.summary.value.daily.length, 0);
  assert.equal(state.summary.value.models?.groups.length, 0);
  assert.equal(state.summary.value.heatmap.status, "unavailable");
});

test("instants take the selected locale and zone while bucket dates keep their calendar day", () => {
  const at = "2026-11-29T23:14:00Z";
  assert.equal(
    whenText(at, { locale: "en-GB", timeZone: "Asia/Tokyo" }),
    "Mon 08:14"
  );
  assert.equal(
    whenText(at, { locale: "en-US", timeZone: "America/Los_Angeles" }),
    "Sun 15:14"
  );
  assert.match(
    whenText(at, { locale: "fr-FR", timeZone: "America/Los_Angeles" }),
    /^dim\. 15:14$/u
  );
  assert.equal(
    formatBucketDay("2026-11-29", { day: "numeric", month: "short" }, "en-GB"),
    "29 Nov"
  );
  assert.equal(
    formatBucketDay("2026-11-29", { day: "numeric", month: "short" }, "en-US"),
    "Nov 29"
  );
});

test("a sign-in's status is heard only once it says ok, not on every check", (context) => {
  const { iii } = fixtureConsole();
  const heard: Parameters<typeof iii.observe>[0][] = [];
  const registry = AtomRegistry.make({
    initialValues: [
      [
        consoleClient,
        {
          ...iii,
          observe: (...given: Parameters<typeof iii.observe>) => {
            heard.push(given[0]);
            return iii.observe(...given);
          },
        },
      ],
    ],
  });
  context.onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(State.accounts);
  assert.deepEqual(
    heard.filter((source) => JSON.stringify(source).includes(signInStatus.id)),
    [
      {
        filters: { "output.status": { $eq: "ok" } },
        function_id: signInStatus.id,
      },
    ]
  );
});

test("leaving the page cancels a sign-in even if its start answers later", async () => {
  const sent = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<typeof signInStart.output.Type>();
  const cancelled = Promise.withResolvers<typeof signInCancel.input.Type>();
  const console = fakeConsole(async (id, payload) => {
    if (id === signInStart.id) {
      sent.resolve(true);
      return await started.promise;
    }
    assert.equal(id, signInCancel.id);
    cancelled.resolve(Schema.decodeUnknownSync(signInCancel.input)(payload));
    return { cancelled: true };
  });
  const registry = console.registry();
  registry.mount(State.signIn);
  registry.get(State.signIn).start("claude");
  await sent.promise;
  assert.equal(registry.get(State.signIn).flow.phase, "starting");
  registry.dispose();
  started.resolve({
    provider: "claude",
    state: "fixture",
    url: "https://example.com/sign-in",
  });
  assert.deepEqual(await cancelled.promise, { state: "fixture" });
});
