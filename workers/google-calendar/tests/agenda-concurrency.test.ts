import "iii-effect/private";
import assert from "node:assert/strict";

import { getAccount } from "connect/contracts";
import { toolReply } from "connect/testing";
import type { ToolSent } from "connect/testing";
import { Effect, Latch, Result } from "effect";
import { googleBlocked } from "google-suite/testing/tools";
import { call } from "iii-effect";
import { test } from "vitest";

import { agenda } from "../src/contracts.ts";
import { at } from "./harness.ts";
import { calendar, range, world } from "./tool-world.ts";

const names = ["work", "second"];
const empty = toolReply.answers({ events: [] });
const one = ({ tool }: ToolSent) =>
  tool === "list_calendars"
    ? toolReply.answers({ calendars: [calendar] })
    : empty;

test.each([1, 2])(
  "a refused calendar list releases the next account at concurrency %i",
  async (concurrency) => {
    const { run, sent, api, faults } = world(
      (asked) => (asked.account === "work" ? googleBlocked : one(asked)),
      250,
      names,
      { concurrency }
    );
    const result = await run(call(agenda, range));
    assert.ok(Result.isSuccess(result), String(result));
    assert.deepEqual(
      result.success.missed.map(({ account }) => account),
      ["work"]
    );
    assert.deepEqual(
      sent.map(({ account, tool }) => [account, tool]),
      [
        ["work", "list_calendars"],
        ["second", "list_calendars"],
        ["second", "list_events"],
      ]
    );
    assert.deepEqual([...api, ...faults], []);
  }
);

test("a question releases the next account and the rerun allocates calendars in account order", async () => {
  let asked = false;
  const secondReady = Latch.makeUnsafe();
  const { run, sent, api, faults } = world(
    ({ tool, account }) =>
      tool === "list_calendars"
        ? toolReply.answers({
            calendars: Array.from(
              { length: account === "work" ? 20 : 10 },
              (_, index) => ({ id: `c${index}@example.com` })
            ),
          })
        : empty,
    250,
    names,
    {
      concurrency: 2,
      asks: (input) => {
        if (
          asked ||
          input.account !== "work" ||
          input.tool !== "list_calendars"
        ) {
          return false;
        }
        asked = true;
        return true;
      },
      // Connect tells the second account its route first.
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId !== getAccount.id) {
          return proceed;
        }
        return at(payload, "account") === "work"
          ? secondReady.await.pipe(Effect.andThen(proceed))
          : proceed.pipe(Effect.tap(() => secondReady.open));
      },
    }
  );
  const stopped = await run(call(agenda, range));
  assert.ok(
    Result.isFailure(stopped) && stopped.failure._tag === "QuestionOpen"
  );
  assert.equal(
    sent.filter(
      ({ account, tool }) => account === "second" && tool === "list_events"
    ).length,
    10
  );
  sent.length = 0;
  await Effect.runPromise(secondReady.close);
  const result = await run(call(agenda, range));
  assert.ok(Result.isSuccess(result), String(result));
  assert.equal(result.success.truncated, true);
  assert.deepEqual(
    sent
      .filter(({ tool }) => tool === "list_calendars")
      .map(({ account }) => account),
    names
  );
  assert.deepEqual(
    names.map(
      (name) =>
        sent.filter(
          ({ account, tool }) => account === name && tool === "list_events"
        ).length
    ),
    [20, 5]
  );
  assert.deepEqual([...api, ...faults], []);
});

test("a tool account releases its place before reading events", async () => {
  const together = Latch.makeUnsafe();
  const reading = new Set<unknown>();
  const { run, api, faults } = world(one, 250, names, {
    concurrency: 2,
    intercept: ({ payload }, proceed) => {
      if (at(payload, "tool") !== "list_events") {
        return proceed;
      }
      return Effect.gen(function* overlap() {
        reading.add(at(payload, "account"));
        if (reading.size === 2) {
          yield* together.open;
        }
        yield* together.await;
        return yield* proceed;
      });
    },
  });
  const result = await run(call(agenda, range));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(result.success.missed, []);
  assert.deepEqual(reading, new Set(names));
  assert.deepEqual([...api, ...faults], []);
});
