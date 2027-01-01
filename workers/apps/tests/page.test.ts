// The page's state without a browser, over an in-memory console client.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { waitFor } from "iii-effect";
import { typedFailure, fakeConsole } from "iii-effect-ui/testing";
import { CallFailed } from "iii-effect/contract";
import type { OnBehalf } from "iii-effect/contract";
import { onTestFinished, test, vi } from "vitest";

import { get, switchAutomation } from "../src/contracts.ts";
import { describe, summarise } from "../src/describe.ts";
import { diagramsOf } from "../src/diagram.ts";
import { indexOf } from "../src/lookup.ts";
import type { AppSummary } from "../src/shapes.ts";
import { actsOf, countsOf, lastRunOf, noneYet, whyNot } from "../ui/src/say.ts";
import {
  apps,
  appView,
  behind,
  canBuild,
  groups,
  groupsOf,
  isLacking,
  names,
  notShown,
  opened,
  removing,
  saved,
  savedRows,
  savedUnread,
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

/** What the page says of a start that failed with this code. */
const startFailing = (code: string) =>
  whyNot(
    new CallFailed({
      code,
      functionId: "apps::saved::start",
      message: "from the engine",
    })
  );

test("a start whose answer was lost is not said to be worth trying again at once: it may have run", () => {
  for (const code of ["answer_unwritten", "invalid_output"]) {
    assert.match(
      startFailing(code),
      /may have gone through.*Look before you try again\.$/u,
      code
    );
  }
  assert.equal(startFailing("TIMEOUT"), "iii did not answer. Try again.");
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
          runsLeft: 0,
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

test("automations that could not be read are told from ones that are not there, until they are", async () => {
  const answers = { isRefusing: true };
  const registry = fakeConsole((id) => {
    assert.equal(id, "apps::automations::list");
    if (answers.isRefusing) {
      throw new Error("the engine did not answer");
    }
    return { automations: [], canSave: false };
  }).registry();
  registry.mount(savedUnread);
  assert.equal(registry.get(savedUnread), false);
  await until("the refusal", () => registry.get(savedUnread));
  answers.isRefusing = false;
  registry.refresh(savedRows);
  await until("the answer", () => !registry.get(savedUnread));
  await until("no automation", () => registry.get(canBuild) === false);
});

const own: AppSummary = {
  app: row.id,
  counts: { events: 0, reactions: 0, schedules: 0, tools: 0, web_addresses: 0 },
  description: "",
  kind: "automation",
  on: true,
  part_of_iii: false,
  title: row.name,
};

test("a list without the automations says so until one that has them, which is asked for by itself", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const answers = { isAway: true };
  const registry = fakeConsole((id) => {
    if (id === "apps::list") {
      return answers.isAway
        ? { apps: [], automations_unread: true }
        : { apps: [own] };
    }
    if (answers.isAway) {
      throw new Error("the store did not answer");
    }
    return { automations: [row], canSave: false };
  }).registry();
  registry.mount(notShown);
  registry.mount(isLacking);
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(registry.get(isLacking), true);
  assert.equal(registry.get(notShown), "any you saved are not shown");
  answers.isAway = false;
  // Nobody asks: no event tells that the store is back.
  await vi.advanceTimersByTimeAsync(5000);
  assert.equal(registry.get(isLacking), false);
  assert.equal(registry.get(notShown), undefined);
  assert.equal(registry.get(names).has(row.id), true);
});

test("a list that was read is believed, whatever an older answer about the automations says", async () => {
  const registry = fakeConsole((id) =>
    id === "apps::list" ? { apps: [] } : { automations: [row], canSave: true }
  ).registry();
  registry.mount(notShown);
  registry.mount(savedRows);
  await until("the automations", () => registry.get(saved).has(row.id));
  await until("the list", () => AsyncResult.isSuccess(registry.get(apps)));
  assert.equal(registry.get(isLacking), false);
  assert.equal(registry.get(notShown), undefined);
});

test("with only the automations' own list refused, the page says what is missing for it", async () => {
  const described = describe(index, "guestbook");
  assert.ok(described);
  const registry = fakeConsole((id, payload) => {
    if (id === "apps::list") {
      return { apps: [own] };
    }
    if (id === "apps::get") {
      const { app } = Schema.decodeUnknownSync(get.input)(payload);
      return app === row.id
        ? { ...described, app, diagrams: [], on: true }
        : { ...described, diagrams: [] };
    }
    throw new Error("the store did not answer");
  }).registry();
  registry.mount(notShown);
  await until(
    "the list's",
    () => registry.get(notShown) === "one that was paused would show as off"
  );
  registry.set(opened, row.id);
  await until(
    "the automation's",
    () =>
      registry.get(notShown) === "its switch and its latest runs are not shown"
  );
  registry.set(opened, "guestbook");
  registry.mount(appView("guestbook"));
  await until("another app", () =>
    AsyncResult.isSuccess(registry.get(appView("guestbook")))
  );
  assert.equal(registry.get(notShown), undefined);
});

test("automations that could not be read again make no other app's view an old one", async () => {
  const described = describe(index, "guestbook");
  assert.ok(described);
  const answers = { isAway: false };
  const registry = fakeConsole((id, payload) => {
    if (id === "apps::list") {
      return { apps: [own] };
    }
    if (id === "apps::get") {
      const { app } = Schema.decodeUnknownSync(get.input)(payload);
      const view = { ...described, app, diagrams: [] };
      return app === row.id ? { ...view, on: true } : view;
    }
    if (answers.isAway) {
      throw new Error("the store did not answer");
    }
    return { automations: [row], canSave: true };
  }).registry();
  registry.mount(behind);
  registry.mount(savedRows);
  await until("the automations", () => registry.get(saved).has(row.id));
  answers.isAway = true;
  registry.refresh(savedRows);
  await until("the list's", () => registry.get(behind) !== undefined);
  const opening = async (name: string) => {
    registry.mount(appView(name));
    registry.set(opened, name);
    assert.equal(registry.get(behind), undefined);
    await until(name, () => AsyncResult.isSuccess(registry.get(appView(name))));
  };
  await opening("guestbook");
  assert.equal(registry.get(behind), undefined);
  // Its switch is from the older answer.
  await opening(row.id);
  assert.notEqual(registry.get(behind), undefined);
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
