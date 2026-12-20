import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { listLibrary } from "../src/contracts.ts";
import { MARKETPLACES } from "../src/service.ts";
import { product, standIn } from "./fixtures.ts";
import type { Sent } from "./fixtures.ts";

const first = "B000000001";
const second = "B000000002";
const home = "api.audible.com";
const away = "api.audible.de";

const books = (request: Sent, store: string, asin: string) => ({
  body: {
    items:
      request.site === store
        ? [product(asin, { origin_type: "Purchase" })]
        : [],
  },
  status: 200,
});

test("the default and a second account keep separate stores across repeated library reads", async () => {
  const { run, sent } = standIn((request) =>
    request.account === "work"
      ? books(request, home, first)
      : books(request, away, second)
  );
  const result = await run(
    Effect.all([
      call(listLibrary, {}),
      call(listLibrary, { account: "other" }),
      call(listLibrary, { account: "work" }),
      call(listLibrary, { account: "other" }),
    ])
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map(({ items }) => items.map(({ asin }) => asin)),
    [[first], [second], [first], [second]]
  );
  for (const account of ["work", "other"]) {
    assert.equal(
      sent.filter(
        (one) => one.account === account && one.query?.num_results === "1"
      ).length,
      MARKETPLACES.length
    );
  }
  assert.ok(
    sent.every(
      (one) =>
        one.service === "audible-app" &&
        one.method === "GET" &&
        one.path === "/1.0/library"
    )
  );
});

test("a rename keeps the stores, a new account with the same name discovers its own", async () => {
  const selected = { account: "original", account_id: "first" };
  const { run, sent } = standIn(
    (request) =>
      selected.account_id === "first"
        ? books(request, home, first)
        : books(request, away, second),
    undefined,
    undefined,
    { account: selected }
  );
  const result = await run(
    Effect.gen(function* read() {
      yield* call(listLibrary, {});
      selected.account = "renamed";
      const same = yield* call(listLibrary, {});
      selected.account_id = "second";
      const replacement = yield* call(listLibrary, {});
      return { same, replacement };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.same.items[0]?.asin, first);
  assert.equal(result.success.replacement.items[0]?.asin, second);
  assert.equal(
    sent.filter((one) => one.query?.num_results === "1").length,
    MARKETPLACES.length * 2
  );
  assert.deepEqual(
    sent
      .filter((one) => one.query?.page !== undefined)
      .map((one) => one.account),
    ["original", "renamed", "renamed"]
  );
});
