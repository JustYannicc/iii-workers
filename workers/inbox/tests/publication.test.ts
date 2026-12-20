import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { answer, ask, settled } from "../src/contracts.ts";
import { barrier, browser, reconcile, reply, request, world } from "./world.ts";

test("two recoveries with the same missing receipt publish one settlement", async () => {
  const { run, mode, events } = world();
  const { id } = await run("drafts", call(ask, request));
  mode.missed = true;
  await run(browser, call(answer, reply(id)));
  mode.missed = false;
  mode.after = barrier("inbox::state::list", "inbox.delivery");
  await Promise.all([run("harness", reconcile), run("harness", reconcile)]);
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], {
    functionId: settled.id,
    dispatch: "remote",
    payload: { id, event_id: `${settled.id}/${id}` },
  });
});

test("a recovery that publishes while the answering worker is paused leaves a receipt the writer rechecks", async () => {
  const { run, mode, events } = world();
  const { id } = await run("drafts", call(ask, request));
  const paused = Promise.withResolvers<boolean>();
  const resume = Promise.withResolvers<boolean>();
  let first = true;
  mode.after = (fn, payload) => {
    if (first && fn === "inbox::state::list" && payload === "inbox.delivery") {
      first = false;
      paused.resolve(true);
      return Effect.promise(async () => {
        await resume.promise;
      });
    }
    return Effect.void;
  };
  const writing = run(browser, call(answer, reply(id)));
  await paused.promise;
  try {
    await run("harness", reconcile);
  } finally {
    resume.resolve(true);
  }
  const saved = await writing;
  assert.equal(saved.status, "answered");
  assert.equal(events.length, 2);
});

test("a crash after publication but before its receipt replays the same event id", async () => {
  const { run, mode, events } = world();
  const { id } = await run("drafts", call(ask, request));
  mode.lostEvent = true;
  await run(browser, call(answer, reply(id)));
  mode.lostEvent = false;
  await run("harness", reconcile);
  await run("harness", reconcile);
  assert.equal(events.length, 3);
  assert.deepEqual(events[2], events[1]);
});

test("the deadline is checked at acceptance even if the winning write completes later", async () => {
  const { run, mode } = world();
  await run(
    browser,
    Effect.gen(function* delayed() {
      const { id } = yield* call(ask, { ...request, expiresAt: 1000 });
      yield* TestClock.adjust(999);
      mode.beforeWrite = () => TestClock.adjust(2);
      const item = yield* call(answer, reply(id));
      assert.equal(item.status, "answered");
    })
  );
});
