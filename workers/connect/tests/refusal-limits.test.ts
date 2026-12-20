import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { stateTake } from "iii-effect/state";
import { test } from "vitest";

import { say } from "../src/said.ts";
import { inScope, makeWorld } from "./harness.ts";
import {
  bad,
  notes,
  refused,
  register,
  rows,
  SCOPE,
} from "./refusal-fixture.ts";

test("each retry counts, with at most one write a minute per worker and id", async () => {
  const writes: string[] = [];
  const world = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (inScope(SCOPE)(payload)) {
      writes.push(functionId);
    }
    return proceed;
  });
  await Effect.runPromise(
    Effect.gen(function* rate() {
      yield* refused();
      yield* TestClock.adjust(59_999);
      yield* refused();
      yield* refused({ ...notes, api: { base_url: "http://bad.example.org" } });
      const latest = (yield* rows())?.[0];
      assert.equal(latest?.count, 3);
      assert.equal(latest?.said, say("services.unsafe-address").text);
      assert.equal(latest?.last_at, new Date(59_999).toISOString());
      assert.deepEqual(writes, ["state::list", "state::set"]);
      yield* TestClock.adjust(1);
      yield* refused();
      assert.deepEqual(writes, ["state::list", "state::set", "state::set"]);
      assert.deepEqual(world.records(SCOPE), [
        {
          count: 4,
          first_at: 0,
          last_at: 60_000,
          written_at: 60_000,
          phrase: { args: {}, id: "services.bad-name" },
          said: say("services.bad-name").text,
          service: "notes",
          worker: "notes",
        },
      ]);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test("the write limit is separate for each worker and id", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* separate() {
      yield* refused();
      yield* refused(bad, "other");
      yield* refused({ ...bad, id: "chat" });
      assert.equal(world.records(SCOPE).length, 3);
      yield* TestClock.adjust("1 minute");
      yield* refused();
      yield* refused(bad, "other");
      yield* refused({ ...bad, id: "chat" });
      const stored = Schema.decodeUnknownSync(
        Schema.Array(Schema.Struct({ count: Schema.Int }))
      )(world.records(SCOPE));
      assert.deepEqual(
        stored.map((record) => record.count),
        [2, 2, 2]
      );
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

const burst = (worker: string, start: number, size: number) =>
  Effect.gen(function* sendBurst() {
    for (let index = start; index < start + size; index += 1) {
      yield* refused({ ...bad, id: `notes-${index}` }, worker);
    }
  });

test("only ten new ids per worker in any minute, even when rows clear", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* limit() {
      yield* burst("notes", 0, 10);
      yield* TestClock.adjust(59_999);
      yield* refused({
        ...notes,
        id: "excess",
        api: { base_url: "http://invalid.example.org" },
      });
      yield* burst("notes", 11, 200);
      yield* refused(bad, "other");
      const listed = (yield* rows()) ?? [];
      assert.equal(listed.length, 11);
      assert.equal(world.records(SCOPE).length, 11);
      const newest = listed.find((row) => row.service === "notes-9");
      assert.equal(newest?.count, 202);
      assert.equal(newest?.said, say("services.bad-name").text);
      assert.equal(listed.find((row) => row.worker === "other")?.count, 1);
      yield* register({ ...notes, id: "notes-9" });
      yield* refused({ ...bad, id: "extra" });
      assert.equal(
        (yield* rows())?.find((row) => row.service === "notes-8")?.count,
        2
      );
      assert.equal(world.records(SCOPE).length, 10);
      yield* TestClock.adjust(1);
      yield* refused({ ...bad, id: "extra" });
      assert.equal(
        (yield* rows())?.some((row) => row.service === "extra"),
        true
      );
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test("a worker filling its twenty places evicts only its own oldest refusal", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* bounded() {
      yield* refused(bad, "other");
      yield* burst("notes", 0, 10);
      yield* TestClock.adjust(1);
      yield* refused({ ...bad, id: "notes-0" });
      yield* TestClock.adjust("1 minute");
      yield* burst("notes", 10, 10);
      // Flushing a retry must not make it newer than the second batch.
      assert.equal((yield* rows())?.length, 21);
      yield* TestClock.adjust("1 minute");
      yield* burst("notes", 20, 1);
      const listed = (yield* rows()) ?? [];
      assert.equal(world.records(SCOPE).length, 21);
      assert.equal(listed.filter((row) => row.worker === "notes").length, 20);
      assert.equal(listed.find((row) => row.worker === "other")?.count, 1);
      assert.ok(listed.some((row) => row.service === "notes-0"));
      assert.ok(listed.some((row) => row.service === "notes-20"));
      assert.ok(!listed.some((row) => row.service === "notes-1"));
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test("at 200 rows, the worker with the most loses its oldest row first", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* crowded() {
      yield* refused(bad, "other");
      for (let index = 0; index < 18; index += 1) {
        yield* burst(`small-${index}`, 0, 10);
      }
      yield* burst("busy", 0, 10);
      yield* TestClock.adjust("1 minute");
      yield* burst("busy", 10, 9);
      assert.equal(world.records(SCOPE).length, 200);
      yield* refused(bad, "newcomer");
      const listed = (yield* rows()) ?? [];
      assert.equal(listed.length, 200);
      assert.equal(world.records(SCOPE).length, 200);
      assert.ok(listed.some((row) => row.worker === "other"));
      assert.ok(listed.some((row) => row.worker === "newcomer"));
      const busy = listed.filter((row) => row.worker === "busy");
      assert.equal(busy.length, 18);
      assert.ok(!busy.some((row) => row.service === "notes-0"));
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test.each(["worker", "global"])(
  "at the %s limit a cleared row makes room before an active one",
  async (limit) => {
    let down = false;
    const world = makeWorld({}, ({ functionId, payload }, proceed) =>
      down && functionId === stateTake.id && inScope(SCOPE)(payload)
        ? Effect.die(new Error("cannot delete"))
        : proceed
    );
    const capacity = limit === "worker" ? 20 : 200;
    await Effect.runPromise(
      Effect.gen(function* reclaim() {
        if (limit === "global") {
          for (let index = 0; index < 19; index += 1) {
            yield* burst(`other-${index}`, 0, 10);
          }
        } else {
          yield* burst("notes", 0, 10);
          yield* TestClock.adjust("1 minute");
        }
        yield* burst("notes", 10, 10);
        yield* TestClock.adjust("1 minute");
        down = true;
        yield* register({ ...notes, id: "notes-19" });
        assert.equal(world.records(SCOPE).length, capacity);
        down = false;
        yield* burst(limit === "worker" ? "notes" : "newcomer", 20, 1);
        const listed = (yield* rows()) ?? [];
        assert.equal(listed.length, capacity);
        assert.equal(world.records(SCOPE).length, capacity);
        assert.ok(listed.some((row) => row.service === "notes-20"));
        assert.ok(!listed.some((row) => row.service === "notes-19"));
        assert.ok(listed.some((row) => row.service === "notes-0"));
      }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
    );
  }
);
