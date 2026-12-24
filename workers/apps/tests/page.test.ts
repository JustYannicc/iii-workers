// The page's state without a browser, over an in-memory console client.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { waitFor } from "iii-effect";
import { typedFailure, fakeConsole } from "iii-effect-ui/testing";
import type { OnBehalf } from "iii-effect/contract";
import { test } from "vitest";

import { switchAutomation } from "../src/contracts.ts";
import { describe, summarise } from "../src/describe.ts";
import { diagramsOf } from "../src/diagram.ts";
import { indexOf } from "../src/lookup.ts";
import type { AppSummary } from "../src/shapes.ts";
import { actsOf, countsOf, lastRunOf, noneYet } from "../ui/src/say.ts";
import {
  apps,
  appView,
  groups,
  groupsOf,
  names,
  opened,
  removing,
  saved,
  savedView,
  search,
  starting,
  switching,
} from "../ui/src/state.ts";
import { snapshot } from "./snapshot.ts";

const index = indexOf(snapshot);
const all = summarise(index);
const titles = (list: readonly { readonly title: string }[]) =>
  list.map(({ title }) => title);

test("the list is in three groups, and a search looks in names and sentences", () => {
  const whole = groupsOf(all, "  ");
  assert.deepEqual(titles(whole.automations), ["Briefing"]);
  assert.deepEqual(titles(whole.apps), ["Guestbook", "Expenses", "Door"]);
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
  assert.deepEqual([...registry.get(names)], ["guestbook"]);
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
  const [guestbook, briefing] = all;
  assert.ok(guestbook && briefing);
  assert.equal(countsOf(guestbook), "2 tools · 1 event");
  assert.equal(countsOf(briefing), "2 tools · 1 schedule");
  const tool = { description: "", function_id: "a::b", title: "B" };
  assert.equal(actsOf({ ...tool, only_reads: true }), "Only looks");
  assert.equal(
    actsOf({ ...tool, acts: "spends", only_reads: false }),
    "Spends your money"
  );
  assert.equal(actsOf({ ...tool, only_reads: false }), undefined);
});

/** Every mark a contract can carry, so a new one has to be said here too. */
const SAID: Readonly<Record<OnBehalf, string>> = {
  acts_physically: "Acts in the real world",
  administers: "Changes the whole setup",
  deletes_for_good: "Deletes for good",
  nobody_else: "Changes your own things",
  sends: "Sends as you",
  sends_to_person: "Tells you something",
  spends: "Spends your money",
};

test("a tool says what it does in the person's name, whatever its contract marks", () => {
  for (const [mark, words] of Object.entries(SAID)) {
    const marked = snapshot.functions.map((one) =>
      one.function_id === "guestbook::compose"
        ? { ...one, metadata: { on_behalf: mark } }
        : one
    );
    const app = describe(
      indexOf({ ...snapshot, functions: marked }),
      "guestbook"
    );
    const tool = app?.tools.find(
      ({ function_id }) => function_id === "guestbook::compose"
    );
    assert.equal(tool && actsOf(tool), words, mark);
  }
});

const until = async (what: string, done: () => boolean) => {
  await Effect.runPromise(waitFor(what, done));
};

const row = {
  description: "Sends the calendar.",
  id: "calendar-1a2b",
  name: "Calendar for the day",
  on: true,
  needsEvent: false,
  removed: false,
  startedBy: "by hand",
};

/** An engine that keeps one automation and does what the page asks of it. */
const keeping = () => {
  const kept = { on: true, removed: false, runs: 0 };
  const console = fakeConsole((id, payload) => {
    switch (id) {
      case "apps::automations::list": {
        return {
          automations: kept.removed ? [] : [{ ...row, on: kept.on }],
          canSave: false,
        };
      }
      case "apps::automations::get": {
        return {
          automation: {
            changedAt: 1,
            createdAt: 1,
            description: row.description,
            id: row.id,
            name: row.name,
            on: kept.on,
            removed: kept.removed,
            revision: 1,
            steps: [{ id: "end", kind: "stop", title: "Stop" }],
            trigger: { kind: "byHand" },
          },
          diagram: { edges: [], nodes: [] },
          runs: Array.from({ length: kept.runs }, (_, at) => ({
            automation: row.id,
            chat: `automation_${row.id}_${at}`,
            run: String(at),
            startedAt: at,
            state: "starting",
          })),
        };
      }
      case "apps::automations::switch": {
        const { to } = Schema.decodeUnknownSync(switchAutomation.input)(
          payload
        );
        kept.on = to === "on";
        kept.removed = to === "remove";
        return { on: kept.on, removed: kept.removed };
      }
      case "apps::automations::run": {
        kept.runs += 1;
        return { chat: "chat", run: "0" };
      }
      default: {
        throw new Error(`unexpected call: ${id}`);
      }
    }
  });
  return { console, registry: console.registry() };
};

test("a saved automation is switched off from the page, and its row says so once told", async () => {
  const { console, registry } = keeping();
  registry.mount(saved);
  await until("the row", () => registry.get(saved).get(row.id)?.on === true);
  const turn = switching(row.id);
  registry.mount(turn);
  registry.set(turn, { id: row.id, to: "off" });
  await Effect.runPromise(AtomRegistry.getResult(registry, turn));
  await console.fire("apps::on-changed");
  await until("off", () => registry.get(saved).get(row.id)?.on === false);
});

test("a run started now shows among the runs", async () => {
  const { console, registry } = keeping();
  const view = savedView(row.id);
  registry.mount(view);
  const before = await Effect.runPromise(
    AtomRegistry.getResult(registry, view)
  );
  assert.equal(before.runs.length, 0);
  const start = starting(row.id);
  registry.mount(start);
  registry.set(start, { id: row.id });
  await Effect.runPromise(AtomRegistry.getResult(registry, start));
  await console.fire("apps::automations::run");
  await until(
    "the run",
    () =>
      AsyncResult.getOrThrow(registry.get(view)).runs[0]?.state === "starting"
  );
});

test("removing one goes back to the list; a refusal stays where it is", async () => {
  const { registry } = keeping();
  const remove = removing(row.id);
  registry.mount(opened);
  registry.set(opened, row.id);
  registry.mount(remove);
  registry.set(remove, { id: row.id });
  await Effect.runPromise(AtomRegistry.getResult(registry, remove));
  assert.equal(registry.get(opened), undefined);

  const refusing = fakeConsole(() => {
    throw typedFailure("apps::automations::switch", {
      _tag: "ChangedMeanwhile",
      id: row.id,
    });
  }).registry();
  refusing.mount(opened);
  refusing.set(opened, row.id);
  refusing.mount(remove);
  refusing.set(remove, { id: row.id });
  const error = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(refusing, remove))
  );
  assert.equal(error._tag, "ChangedMeanwhile");
  assert.equal(refusing.get(opened), row.id);
});

test("a row says when an automation last ran and what came of it", () => {
  assert.equal(lastRunOf({}), "Has not run yet");
  const ran = {
    automation: "a-1",
    chat: "automation_a-1_r",
    run: "r",
    startedAt: 1_798_000_000_000,
  };
  assert.match(
    lastRunOf({ lastRun: { ...ran, state: "waitingForYou" } }),
    /^Last run .+: Waiting for you$/u
  );
  assert.match(
    lastRunOf({ lastRun: { ...ran, state: "failed", why: "No such mail" } }),
    /: Failed\. No such mail$/u
  );
});

test("where nothing can be built, the page does not ask for it", () => {
  assert.match(noneYet(true), /Describe one in a chat/u);
  assert.equal(
    noneYet(false),
    "None yet. Building automations comes with a later update."
  );
  assert.equal(noneYet(undefined), "None yet.");
});
