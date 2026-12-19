// The account check as the machine's verify calls it from the command line: whoami against the
// stand-in homeserver with the worker's own token, answering whose token it is and whether that is
// the configured account. Its failures name only their kind, and the token is never in what it
// answers, what it fails with or its wide event.
import assert from "node:assert/strict";

import { call, eventText } from "iii-effect";
import { test } from "vitest";

import { accountCheck } from "../src/contracts.ts";
import { SERVER, USER } from "./homeserver.ts";
import { MATRIX_TOKEN, world } from "./world.ts";
import type { World } from "./world.ts";

/** The engine's name for a person's `iii call`. */
const CLI = "iii-cli:call";

const check = async (w: World) => await w.run(call(accountCheck, {}), CLI);

type Checked = Awaited<ReturnType<typeof check>>;

const tokenStaysIn = (w: World, result: Checked) => {
  const seen = [
    JSON.stringify(result),
    result._tag === "Failure" ? String(result.failure) : "",
    eventText(w.events),
  ].join("\n");
  assert.ok(!seen.includes(MATRIX_TOKEN), "the token left the worker");
  assert.ok(!seen.includes("Bearer"), "a header left the worker");
};

test("a token the homeserver takes for the configured account is ok", async () => {
  const w = await world();
  const result = await check(w);
  assert.deepEqual(result._tag === "Success" && result.success, {
    found: { count: 0, logins: [], unchecked: [] },
    ok: true,
    user_id: USER,
  });
  assert.deepEqual(
    w.hs.recorded.map((each) => [each.method, each.path]),
    [["GET", "/_matrix/client/v3/account/whoami"]]
  );
  tokenStaysIn(w, result);
});

test("a token of another account is not ok, and names that account", async () => {
  const w = await world();
  const other = `@someone:${SERVER}`;
  w.hs.account.user = other;
  const result = await check(w);
  assert.deepEqual(result._tag === "Success" && result.success, {
    found: { count: 0, logins: [], unchecked: [] },
    ok: false,
    user_id: other,
  });
  tokenStaysIn(w, result);
});

test("a token the homeserver refuses is null and not ok", async () => {
  const w = await world({ accepts: "another-token" });
  const result = await check(w);
  assert.deepEqual(result._tag === "Success" && result.success, {
    found: { count: 0, logins: [], unchecked: [] },
    ok: false,
    user_id: null,
  });
  tokenStaysIn(w, result);
});

test("a homeserver that does not answer is BackendUnavailable, naming only that", async () => {
  const w = await world();
  w.hs.account.down = true;
  const result = await check(w);
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BackendUnavailable",
    JSON.stringify(result)
  );
  assert.equal(result.failure.reason, "the account check found no answer");
  assert.ok(!String(result.failure).includes(w.machine.homeserver));
  tokenStaysIn(w, result);
});

test("a machine that is not set up is BackendUnavailable, reaching nothing", async () => {
  const w = await world({
    unset: "messages-bridges is not set up on this machine",
  });
  const result = await check(w);
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BackendUnavailable",
    JSON.stringify(result)
  );
  assert.equal(
    result.failure.reason,
    "the account check found not set up on this machine"
  );
  assert.deepEqual(w.hs.recorded, []);
  tokenStaysIn(w, result);
});

test("a bridge that never answers keeps nothing back: ok comes back, and that network is named as not looked at", async () => {
  const w = await world({ secondBridge: "stalled" });
  const result = await check(w);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.ok, true);
  assert.deepEqual(result.success.found, {
    count: 0,
    logins: [],
    unchecked: ["signal"],
  });
});
