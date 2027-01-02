import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { setUpByHand } from "connect/testing";
import { Duration, Effect, Exit, Fiber } from "effect";
import type { Layer } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed } from "iii-effect";
import { test } from "vitest";

import { createAccount, services } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import {
  listAccounts,
  listServices,
  mcpAccountsList,
} from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import { listServicesLive } from "../src/services.ts";
import type { World } from "./harness.ts";
import { MCP_URL, mcpWorld } from "./mcp-world.ts";
import { caller, notes, PAGE } from "./refusal-fixture.ts";

const ids = [
  "google",
  ...Array.from({ length: 8 }, (_, index) => `notes-${index}`),
];
const names = ["first", "second", "third"];
const seed = Effect.gen(function* seed() {
  for (const id of ids) {
    yield* services.set(id, { ...notes, id });
    for (const account of names) {
      yield* createAccount({
        account,
        account_id: `${id}-${account}`,
        connected_at: "2026-01-01T00:00:00.000Z",
        identity: { id: account, name: account },
        on: { [id]: notes.api.base_url },
        scopes: [],
        service: id,
        status: "connected",
      });
    }
  }
});

/** Each call leaving connect costs one tick. Start after registration and account creation. */
const measure = async <A, E>(
  list: Effect.Effect<A, E, Layer.Success<World["layer"]>>,
  id: string,
  expected: { calls: number; ticks: number }
) => {
  let calls = 0;
  let measuring = false;
  const { mcp, run } = mcpWorld({
    intercept: (_request, proceed) =>
      measuring
        ? Effect.gen(function* read() {
            calls += 1;
            return yield* Effect.delay(proceed, 1);
          })
        : proceed,
  });
  for (const name of names) {
    setUpByHand(mcp, `cloudflare-${name}`, MCP_URL);
  }
  const exit = await run(
    Effect.gen(function* measureList() {
      yield* seed;
      measuring = true;
      const fiber = yield* list.pipe(
        caller(id, PAGE),
        Effect.timed,
        Effect.forkChild
      );
      // The stand-in workers answer through promises. Let them finish at the same virtual time.
      for (
        let tick = 0;
        tick <= expected.ticks && fiber.pollUnsafe() === undefined;
        tick += 1
      ) {
        yield* Effect.promise(async () => {
          await setImmediate();
        });
        if (fiber.pollUnsafe() === undefined) {
          yield* TestClock.adjust(1);
        }
      }
      assert.ok(fiber.pollUnsafe(), "list still waiting after its last tick");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [elapsed, result] = exit.value;
  assert.deepEqual({ calls, ticks: Duration.toMillis(elapsed) }, expected);
  return result;
};

test("MCP accounts read the checks, then one inventory including the service registry", async () => {
  // The added and suggested servers are one call more in the same round.
  const result = await measure(
    mcpAccountsListLive.handler({}),
    mcpAccountsList.id,
    { calls: 7, ticks: 2 }
  );
  assert.deepEqual(
    result.services[0]?.accounts.map(({ label }) => label),
    names
  );
});

test("accounts read the stores together, then the choices and any leftover keys", async () => {
  const result = await measure(listAccountsLive.handler({}), listAccounts.id, {
    calls: 9,
    ticks: 3,
  });
  assert.deepEqual(
    result.accounts.map(({ service, account }) => [service, account]),
    ids.flatMap((id) => names.map((name) => [id, name]))
  );
});

test("services read registration and name records in two rounds and ask for workers once", async () => {
  const result = await measure(listServicesLive.handler({}), listServices.id, {
    calls: 8,
    ticks: 2,
  });
  assert.deepEqual(
    result.services.map(({ id }) => id),
    ["cloudflare", ...ids]
  );
  assert.deepEqual(
    result.services.find(({ id }) => id === "google")?.accounts,
    names
  );
  assert.equal(result.services[0]?.declared?.owner, "running");
});

test("an unanswered worker list keeps services visible and owners unknown until the next call", async () => {
  let away = true;
  const { run } = mcpWorld({
    intercept: ({ functionId }, proceed) =>
      functionId === workersList.id && away
        ? Effect.fail(
            new CallFailed({ functionId, code: "TIMEOUT", message: "silent" })
          )
        : proceed,
  });
  const page = listServicesLive.handler({}).pipe(caller(listServices.id, PAGE));
  const exit = await run(
    Effect.gen(function* interrupted() {
      yield* services.set(notes.id, notes);
      const before = yield* page;
      away = false;
      return { before, after: yield* page };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, after } = exit.value;
  assert.deepEqual(
    before.services.map(({ id }) => id),
    ["cloudflare", "notes"]
  );
  assert.equal(before.services[0]?.declared?.owner, "unknown");
  assert.deepEqual(
    after.services.map(({ id }) => id),
    ["cloudflare"]
  );
  assert.equal(after.services[0]?.declared?.owner, "running");
});
