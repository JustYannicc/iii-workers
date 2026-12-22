import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { workersList } from "../src/callees.ts";
import { generationOf } from "../src/clients.ts";
import { check, self, status } from "../src/contracts.ts";
import { fixture, newKey, run, runSilent } from "./support.ts";

const CLIENT_CONNECTION = "conn-client";
const SERVER_CONNECTION = "conn-secrets";

/** A client signed in with this digest, and the secrets worker that asks about it. */
const signedIn = (digest: string, functions = ["secrets::lend::ask"]) => {
  const state = fixture([{ digest, functions, id: "t3-lender" }]);
  state.workers.set(
    CLIENT_CONNECTION,
    `rbac-proxy:c.t3-lender.${generationOf(digest)}::t3`
  );
  state.workers.set(SERVER_CONNECTION, "secrets");
  return state;
};

/** The secrets worker asking whether the client's connection may call this function now. */
const ask = (functionId = "secrets::lend::ask") =>
  call(check, { function_id: functionId, worker_id: CLIENT_CONNECTION });
const SECRETS = { caller: "secrets" };

test("check fails once the engine has not answered for five seconds", async () => {
  const { result, waited } = await runSilent(
    signedIn(newKey().digest),
    workersList.id,
    ask(),
    "secrets"
  );
  assert.ok(waited);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "CallFailed");
});

test("answers the client id for a function it holds now", async () => {
  const { result } = await run(signedIn(newKey().digest), ask(), SECRETS);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { client: "t3-lender" });
});

test("refuses at once once the client is removed, narrowed or given a new key", async () => {
  const key = newKey();
  const removed = signedIn(key.digest);
  removed.clients = [];
  const narrowed = signedIn(key.digest);
  narrowed.clients = [
    { digest: key.digest, functions: ["secrets::lend::get"], id: "t3-lender" },
  ];
  const rekeyed = signedIn(key.digest);
  rekeyed.clients = [
    {
      digest: newKey().digest,
      functions: ["secrets::lend::ask"],
      id: "t3-lender",
    },
  ];
  const cases = [
    ["removed", removed],
    ["narrowed", narrowed],
    ["new key", rekeyed],
  ] as const;
  const results = await Promise.all(
    cases.map(async ([, state]) => await run(state, ask(), SECRETS))
  );
  for (const [index, { result }] of results.entries()) {
    const why = cases[index]?.[0] ?? "case";
    assert.ok(result._tag === "Failure", why);
    assert.equal(result.failure._tag, "NotAllowed", why);
  }
});

test("refuses a function the client was not given, and any asker that is itself a client", async () => {
  const state = signedIn(newKey().digest);
  const offList = await run(state, ask("secrets::lend::get"), SECRETS);
  assert.ok(offList.result._tag === "Failure");
  const askers = [
    state.workers.get(CLIENT_CONNECTION),
    "rbac-proxy:anything",
    "",
  ];
  const results = await Promise.all(
    askers.map(async (caller) => await run(state, ask(), { caller }))
  );
  for (const [index, { result }] of results.entries()) {
    assert.ok(result._tag === "Failure", askers[index]);
    assert.equal(result.failure._tag, "NotAllowed", askers[index]);
  }
});

test("refuses a name that joins one client's id with another's key", async () => {
  const mine = newKey();
  const theirs = newKey();
  const state = signedIn(mine.digest);
  state.clients.push({
    digest: theirs.digest,
    functions: ["secrets::lend::ask"],
    id: "other",
  });
  state.workers.set(
    CLIENT_CONNECTION,
    `rbac-proxy:c.other.${generationOf(mine.digest)}::t3`
  );
  const { result } = await run(state, ask(), SECRETS);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotAllowed");
});

test("refuses a pinned name that does not start the connection's own", async () => {
  const { digest } = newKey();
  const state = signedIn(digest);
  state.workers.set(
    CLIENT_CONNECTION,
    `x-rbac-proxy:c.t3-lender.${generationOf(digest)}::t3`
  );
  const { result } = await run(state, ask(), SECRETS);
  assert.ok(result._tag === "Failure");
});

test("refuses a connection that is not a signed-in client's", async () => {
  const state = signedIn(newKey().digest);
  state.workers.set(CLIENT_CONNECTION, "t3");
  const { result } = await run(state, ask(), SECRETS);
  assert.ok(result._tag === "Failure");
  state.workers.set(
    CLIENT_CONNECTION,
    "rbac-proxy:c.t3-lenderx.000000000000::t3"
  );
  const lookalike = await run(state, ask(), SECRETS);
  assert.ok(lookalike.result._tag === "Failure");
});

test("self and check refuse a connection that declared no name", async () => {
  const state = signedIn(newKey().digest);
  const own = await run(state, call(self, {}), { caller: "" });
  assert.ok(own.result._tag === "Failure");
  assert.equal(own.result.failure._tag, "NotAllowed");
  state.workers.set(CLIENT_CONNECTION, "");
  const { result } = await run(state, ask(), SECRETS);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotAllowed");
});

test("self answers a signed-in client its own grant by the name the engine gives it, and nobody else", async () => {
  const state = signedIn(newKey().digest);
  const name = state.workers.get(CLIENT_CONNECTION);
  // A client that declared no process id is on no listing of the engine's.
  state.workers.clear();
  const own = await run(state, call(self, {}), { caller: name });
  assert.ok(own.result._tag === "Success");
  assert.deepEqual(own.result.success, {
    client: "t3-lender",
    functions: ["secrets::lend::ask", "client-auth::self"],
  });
  const other = await run(state, call(self, {}), SECRETS);
  assert.ok(other.result._tag === "Failure");
});

test("status lists refused clients by id with why, never a digest", async () => {
  const key = newKey();
  const state = fixture([
    { digest: key.digest, functions: ["mail::send"], id: "too-wide" },
    { digest: newKey().digest, functions: [], id: "broken" },
  ]);
  const { result } = await run(state, call(status, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    grantable: 2,
    proxy: true,
    refused: [
      { client: "too-wide", reason: "above_ceiling" },
      { client: "broken", reason: "malformed" },
    ],
  });
  assert.ok(!JSON.stringify(result.success).includes(key.digest));
});
