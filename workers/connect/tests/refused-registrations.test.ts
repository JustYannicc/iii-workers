import assert from "node:assert/strict";

import { Effect, Exit, Layer, Logger, Schema } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { removeService } from "../src/contracts.ts";
import type { ServiceDescription } from "../src/contracts.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { Declared, judge, NOTHING_DECLARED } from "../src/declared-entries.ts";
import { registerDeclared } from "../src/declared.ts";
import { say } from "../src/said.ts";
import { removeServiceLive } from "../src/service-owners.ts";
import { inScope, makeWorld } from "./harness.ts";
import {
  bad,
  caller,
  notes,
  PAGE,
  refused,
  register,
  rows,
  SCOPE,
} from "./refusal-fixture.ts";

test("a comma name leaves just the refusal, visible to the app alone even after a restart", async () => {
  const world = makeWorld();
  const failure = await Effect.runPromise(
    refused().pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
  const said = say("services.bad-name").text;
  assert.equal(failure.reason, said);
  assert.deepEqual(world.records(SCOPE), [
    {
      count: 1,
      first_at: 0,
      last_at: 0,
      written_at: 0,
      phrase: { args: {}, id: "services.bad-name" },
      said,
      service: "notes",
      worker: "notes",
    },
  ]);
  await Effect.runPromise(
    Effect.gen(function* listed() {
      for (const worker of ["mcp-apps", "notes", ""]) {
        assert.equal(yield* rows(worker), undefined);
      }
      assert.deepEqual(yield* rows(), [
        {
          count: 1,
          last_at: new Date(0).toISOString(),
          said,
          said_id: "services.bad-name",
          service: "notes",
          worker: "notes",
        },
      ]);
      assert.deepEqual(yield* rows("connect"), yield* rows());
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test("invalid ids share one entry, without the id in state or on the page", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* invalid() {
      yield* refused({ ...notes, id: "private@example.org" });
      yield* refused({ ...notes, id: "Another,invalid" });
      const said = say("services.bad-id").text;
      assert.deepEqual(world.records(SCOPE), [
        {
          count: 1,
          first_at: 0,
          last_at: 0,
          written_at: 0,
          phrase: { args: {}, id: "services.bad-id" },
          said,
          service: "invalid id",
          worker: "notes",
        },
      ]);
      assert.deepEqual(yield* rows(), [
        {
          count: 2,
          last_at: new Date(0).toISOString(),
          said,
          said_id: "services.bad-id",
          worker: "notes",
        },
      ]);
      assert.deepEqual(world.records("connect.services"), []);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test.each(["notes", PAGE])(
  "removal by %s keeps refusals and re-registration clears only the owner's",
  async (remover) => {
    const world = makeWorld();
    await Effect.runPromise(
      Effect.gen(function* cleared() {
        yield* refused();
        yield* register(notes);
        assert.equal(yield* rows(), undefined);
        const taken = yield* refused(notes, "other");
        assert.equal(taken.said?.id, "service-owners.belongs");
        yield* refused();
        const before = yield* rows();
        assert.equal(before?.length, 2);
        yield* removeServiceLive
          .handler({ service: notes.id })
          .pipe(caller(removeService.id, remover));
        assert.deepEqual(yield* rows(), before);
        assert.equal(world.records(SCOPE).length, 2);
        yield* register(notes);
        assert.deepEqual(
          (yield* rows())?.map((row) => row.worker),
          ["other"]
        );
        assert.equal(world.records(SCOPE).length, 1);
      }).pipe(Effect.provide(world.layer))
    );
  }
);

test("a refused suite leaves neither its id nor its name in the stored phrase", async () => {
  const world = makeWorld({ owner_reads: [notes.id] });
  const failure = await Effect.runPromise(
    refused({
      ...notes,
      auth: { ...notes.auth, checked_by: "worker", read_by: "owner" },
      suite: { id: "private-suite", name: "Private Suite" },
    }).pipe(Effect.provide(world.layer))
  );
  assert.equal(failure.said?.id, "services.owner-read-suite");
  assert.equal(failure.said?.args.suite, "private-suite");
  const stored = JSON.stringify(world.records(SCOPE));
  assert.match(stored, /services\.owner-read-suite/u);
  assert.doesNotMatch(stored, /private-suite|Private Suite/u);
});

test("only the worker's attempt to claim a declared id is recorded, never the declaration itself", async () => {
  const world = makeWorld();
  const declarations: Declarations = {
    ...NOTHING_DECLARED,
    entries: judge([{ description: bad, owner: "notes" }]),
    file: "read",
    outcomes: new Map(),
    workerRefused: new Set<string>(),
  };
  await Effect.runPromise(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      assert.equal(declarations.outcomes.get(0)?.phrase, "services.bad-name");
      assert.deepEqual(world.records(SCOPE), []);
      const failure = yield* refused(notes, "other");
      assert.equal(failure.said?.id, "services.declared");
      assert.ok(declarations.workerRefused.has(notes.id));
      const listed = yield* rows();
      assert.equal(listed?.length, 1);
      assert.equal(listed?.[0]?.worker, "other");
      assert.equal(listed?.[0]?.said_id, "services.declared");
      assert.match(listed?.[0]?.said ?? "", /is declared/u);
    }).pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(world.layer)
    )
  );
});

test("a defect reading a closed suite is not a registration refusal", async () => {
  const world = makeWorld({}, ({ payload }, proceed) =>
    inScope("connect.declared-copies")(payload)
      ? Effect.die(new Error("state unavailable"))
      : proceed
  );
  const exit = await Effect.runPromiseExit(
    register(notes).pipe(Effect.provide(world.layer))
  );
  assert.ok(Exit.isFailure(exit));
  assert.equal(exit.cause.reasons[0]?._tag, "Die");
  assert.match(String(exit.cause), /could not read which suites/u);
  assert.deepEqual(world.records(SCOPE), []);
});

test("even a step sign-in's name in a phrase stays out of the saved sentence", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* steps() {
      const description = {
        auth: { kept: "on_machine", type: "worker_steps" },
        id: "chat",
        name: "Private Chat",
      } satisfies ServiceDescription;
      const failure = yield* refused(description, "notes");
      assert.equal(failure.said?.id, "steps.worker-named");
      assert.doesNotMatch(failure.reason, /Private Chat/u);
      assert.doesNotMatch(
        JSON.stringify(world.records(SCOPE)),
        /Private Chat/u
      );
      assert.match(
        (yield* rows())?.[0]?.said ?? "",
        /^a service may be signed in/u
      );
    }).pipe(Effect.provide(world.layer))
  );
});

test("a refusal expires 24 hours after the last retry, even one between writes", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* expires() {
      yield* refused();
      yield* TestClock.adjust(1);
      yield* refused();
      yield* TestClock.adjust(86_399_999);
      assert.equal((yield* rows())?.[0]?.count, 2);
      yield* TestClock.adjust(1);
      assert.equal(yield* rows(), undefined);
      assert.deepEqual(world.records(SCOPE), []);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test("only worker names that fit the engine's rule and 64 characters reach the record", async () => {
  const world = makeWorld();
  const valid = `1_test-${"x".repeat(57)}`;
  await Effect.runPromise(
    Effect.gen(function* names() {
      yield* refused(bad, valid);
      for (const worker of [
        `${valid}x`,
        "worker.name",
        "A",
        "-name",
        "name/other",
        "",
      ]) {
        yield* refused(bad, worker);
      }
      assert.deepEqual(
        (yield* rows())?.map(({ worker, count }) => [worker, count]),
        [
          [valid, 1],
          ["a worker", 6],
        ]
      );
      const stored = Schema.decodeUnknownSync(
        Schema.Array(Schema.Struct({ worker: Schema.String }))
      )(world.records(SCOPE));
      assert.deepEqual(stored.map((row) => row.worker).toSorted(), [
        valid,
        "a worker",
      ]);
      // An unrelated invalid name cannot prove it was the caller behind that row.
      yield* register(notes, "different.name");
      assert.equal(world.records(SCOPE).length, 2);
    }).pipe(Effect.provide(world.layer))
  );
});

test("a refusal is logged once per reason, with connect's own sentence alone", async () => {
  const world = makeWorld();
  const lines: string[] = [];
  const capture = Logger.layer([
    Logger.make(({ message }) => {
      lines.push(JSON.stringify(message));
    }),
  ]);
  const insecure = {
    ...notes,
    api: { base_url: "http://notes.example.org/private-path" },
  };
  await Effect.runPromise(
    Effect.gen(function* refusals() {
      yield* refused();
      yield* refused();
      yield* refused(insecure);
    }).pipe(
      Effect.provide(Layer.mergeAll(TestClock.layer(), world.layer, capture))
    )
  );
  const logged = lines.filter((line) =>
    line.includes("A service's registration was refused")
  );
  assert.equal(logged.length, 2);
  assert.equal(logged[0]?.includes(say("services.bad-name").text), true);
  assert.ok(!lines.some((line) => line.includes("private-path")));
});
