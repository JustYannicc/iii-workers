// The page's state without a browser, over an in-memory console client.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { typedFailure, fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { describe, summarise } from "../src/describe.ts";
import { diagramsOf } from "../src/diagram.ts";
import { indexOf } from "../src/lookup.ts";
import type { AppSummary } from "../src/shapes.ts";
import { actsOf, countsOf } from "../ui/src/say.ts";
import {
  apps,
  appView,
  groups,
  groupsOf,
  names,
  search,
} from "../ui/src/state.ts";
import { snapshot } from "./snapshot.ts";

const index = indexOf(snapshot);
const all = summarise(index);
const titles = (list: readonly { readonly title: string }[]) =>
  list.map(({ title }) => title);

test("the list is in three groups, and a search looks in names and sentences", () => {
  const whole = groupsOf(all, "  ");
  assert.deepEqual(titles(whole.automations), ["Briefing"]);
  assert.deepEqual(titles(whole.apps), ["Greeter", "Expenses", "Door"]);
  assert.deepEqual(titles(whole.partsOfIii), ["Cron", "iii Telemetry"]);
  assert.deepEqual(titles(groupsOf(all, "PAYS exp").apps), ["Expenses"]);
  assert.deepEqual(titles(groupsOf(all, "times").partsOfIii), ["Cron"]);
  assert.deepEqual(groupsOf(all, "nothing like it").apps, []);
});

test("the list reads again when an app changed, and keeps what it shows meanwhile", async () => {
  let shown: readonly AppSummary[] = all.slice(0, 1);
  const console = fakeConsole(() => ({ apps: shown }));
  const registry = console.registry();
  registry.mount(search);
  registry.mount(groups);
  registry.mount(names);
  await Effect.runPromise(AtomRegistry.getResult(registry, apps));
  assert.deepEqual([...registry.get(names)], ["greeter"]);
  shown = all;
  const fired = console.fire("apps::on-changed");
  assert.ok(AsyncResult.isSuccess(registry.get(groups)));
  await fired;
  await Effect.runPromise(
    AtomRegistry.getResult(registry, apps, { suspendOnWaiting: true })
  );
  assert.equal(registry.get(names).size, all.length);
});

test("an app that is gone fails as the contract says", async () => {
  const console = fakeConsole(() => {
    throw typedFailure("apps::get", { _tag: "AppNotFound", app: "gone" });
  });
  const registry = console.registry();
  registry.mount(appView("gone"));
  const error = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, appView("gone")))
  );
  assert.equal(error._tag, "AppNotFound");
});

test("one app's view arrives whole through the contract", async () => {
  const described = describe(index, "briefing");
  assert.ok(described);
  const app = { ...described, diagrams: diagramsOf(described) };
  const registry = fakeConsole(() => app).registry();
  registry.mount(appView("briefing"));
  assert.deepEqual(
    await Effect.runPromise(
      AtomRegistry.getResult(registry, appView("briefing"))
    ),
    app
  );
});

test("what a row and a tool say", () => {
  const [greeter, briefing] = all;
  assert.ok(greeter && briefing);
  assert.equal(countsOf(greeter), "2 tools · 1 event");
  assert.equal(countsOf(briefing), "2 tools · 1 schedule");
  const tool = { description: "", function_id: "a::b", title: "B" };
  assert.equal(actsOf({ ...tool, only_reads: true }), "Only looks");
  assert.equal(
    actsOf({ ...tool, acts: "spends", only_reads: false }),
    "Spends your money"
  );
  assert.equal(actsOf({ ...tool, only_reads: false }), undefined);
});
