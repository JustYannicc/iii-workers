import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation } from "iii-effect";
import { test } from "vitest";

import {
  listServices,
  registerService,
  removeService,
} from "../src/contracts.ts";
import type { Service, ServiceDescription } from "../src/contracts.ts";
import { say } from "../src/said.ts";
import { removeServiceLive } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { inScope, makeWorld } from "./harness.ts";

const SCOPE = "connect.refused-registrations";
const PAGE = "browser:tab";
const notes = {
  api: {
    base_url: "https://notes.example.org",
    headers: { "X-Version": "private-version" },
  },
  auth: { in: "header", name: "X-Notes", type: "api_key" },
  id: "notes",
  name: "Notes",
} satisfies Service;
const bad = { ...notes, name: "Notes, Inc" };

const caller = (functionId: string, worker: string) =>
  Effect.provideService(CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId,
    invocationId: "test",
    within: undefined,
  });

const register = (description: ServiceDescription, worker = "notes") =>
  registerServiceLive
    .handler(Schema.decodeUnknownSync(registerService.input)(description))
    .pipe(caller(registerService.id, worker));

const refused = (description: ServiceDescription = bad, worker = "notes") =>
  Effect.flip(register(description, worker));

const rows = (worker = PAGE) =>
  listServicesLive.handler({}).pipe(
    caller(listServices.id, worker),
    Effect.map(
      (result) =>
        Schema.decodeUnknownSync(listServices.output)(result)
          .refused_registrations
    )
  );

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
          worker: "notes",
        },
      ]);
      assert.deepEqual(world.records("connect.services"), []);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});

test("registration clears just its own refusal and removal clears the id for all workers", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* cleared() {
      yield* refused();
      yield* register(notes);
      assert.equal(yield* rows(), undefined);
      yield* refused(notes, "other");
      yield* refused();
      yield* register(notes);
      assert.deepEqual(
        (yield* rows())?.map((row) => row.worker),
        ["other"]
      );
      yield* refused();
      yield* refused({ ...bad, id: "chat" });
      yield* removeServiceLive
        .handler({ service: notes.id })
        .pipe(caller(removeService.id, PAGE));
      assert.deepEqual(
        (yield* rows())?.map((row) => row.service),
        ["chat"]
      );
      assert.equal(world.records(SCOPE).length, 1);
    }).pipe(Effect.provide(world.layer))
  );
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

test("the 201st pair evicts the one least recently refused", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* bounded() {
      yield* refused({ ...bad, id: "notes-0" });
      yield* refused({ ...bad, id: "notes-1" });
      yield* TestClock.adjust(1);
      yield* refused({ ...bad, id: "notes-1" });
      yield* TestClock.adjust(1);
      yield* refused({ ...bad, id: "notes-0" });
      for (let index = 2; index < 200; index += 1) {
        yield* refused({ ...bad, id: `notes-${index}` });
      }
      // Writing the two pending retries must not make them newer than the other 198.
      yield* TestClock.adjust("1 minute");
      assert.equal((yield* rows())?.length, 200);
      yield* refused({ ...bad, id: "notes-200" });
      const ids = (yield* rows())?.map((row) => row.service) ?? [];
      assert.equal(ids.length, 200);
      assert.equal(world.records(SCOPE).length, 200);
      assert.ok(ids.includes("notes-0"));
      assert.ok(ids.includes("notes-200"));
      assert.ok(!ids.includes("notes-1"));
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
});
