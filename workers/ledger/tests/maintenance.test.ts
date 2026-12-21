import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import { fetchPrices, pricesWhenDue, savePrices } from "../src/maintenance.ts";
import { reportClient } from "./report-client.ts";

const request = async (body: string, status: number) =>
  await fetchPrices.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, async (input, options) => {
      assert.equal(
        input instanceof URL ? input.href : input,
        "https://models.dev/api.json"
      );
      assert.equal(options?.method, "GET");
      assert.equal(options?.redirect, "error");
      assert.equal(options?.credentials, "omit");
      assert.equal(await new Request(input, options).text(), "");
      assert.deepEqual([...new Headers(options?.headers).keys()], []);
      return new Response(body, { status });
    }),
    Effect.result,
    Effect.runPromise
  );

test("price refresh sends no usage, credentials or trace and fails closed on bad feeds", async () => {
  const feed = JSON.stringify({
    example: {
      id: "example",
      models: { small: { id: "small", cost: { input: 2, output: 3 } } },
    },
  });
  const accepted = await request(feed, 200);
  assert.ok(Result.isSuccess(accepted));
  assert.equal(accepted.success.hash.length, 64);
  assert.ok(Result.isFailure(await request("bad", 200)));
  assert.ok(Result.isFailure(await request(feed, 503)));
});

test("offline retention never contacts the catalog, including on an empty database", async () => {
  let calls = 0;
  const outcomes = await Effect.runPromise(
    Effect.all([
      Effect.result(pricesWhenDue(true, "offline")),
      Effect.result(pricesWhenDue(false, "online")),
      Effect.result(pricesWhenDue(true, "invalid")),
    ]).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, () => {
        calls += 1;
        throw new Error("Unexpected network request");
      })
    )
  );
  assert.equal(calls, 0);
  assert.deepEqual(outcomes.slice(0, 2), [
    Result.succeed(null),
    Result.succeed(null),
  ]);
  assert.equal(outcomes[2]._tag, "Failure");
});

test("a price write takes the capture's shared lock inside its transaction before inserting", async () => {
  const statements: string[] = [];
  const record = (sql: string) =>
    Effect.sync(() => {
      statements.push(sql.replaceAll(/\s+/gu, " ").trim());
      return [];
    });
  const client = reportClient(record, record);
  await Effect.runPromise(
    savePrices({ retrieved: 1, hash: "h", rates: {} }).pipe(
      Effect.provideServiceEffect(SqlClient.SqlClient, client),
      Effect.provide(Reactivity.layer)
    )
  );
  const lock = statements.indexOf(
    "SELECT pg_advisory_xact_lock_shared(173045, -1)"
  );
  const insert = statements.findIndex((s) =>
    s.startsWith("INSERT INTO ledger_rates")
  );
  assert.notEqual(lock, -1, "the price write took no capture lock");
  assert.ok(lock < insert, "the price write inserted before locking");
  assert.match(statements[0] ?? "", /^BEGIN/u);
  assert.match(statements.at(-1) ?? "", /^COMMIT/u);
});
