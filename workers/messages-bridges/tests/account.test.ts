// The account check as the machine's verify calls it from the command line: whoami against the
// stand-in homeserver with the worker's own token, answering whose token it is and whether that is
// the configured account. Its failures name only their kind, and the token is never in what it
// answers, what it fails with or its wide event. Only the command line may ask: any other worker is
// refused before anything is read, since the answer names the logins found and who they are.
import assert from "node:assert/strict";

import { call, eventText } from "iii-effect";
import { Refused } from "messages/backend";
import { test } from "vitest";

import { accountCheck } from "../src/contracts.ts";
import { LOGIN, PHONE } from "./bridge.ts";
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
    shared_rooms: { networks: [], unchecked: [] },
    user_id: USER,
    waiting_rooms: { networks: [], unchecked: [] },
  });
  // whoami, then one sync of each room's bridge info for the rooms that name no receiver.
  assert.deepEqual(
    w.hs.recorded.map((each) => [each.method, each.path]),
    [
      ["GET", "/_matrix/client/v3/account/whoami"],
      ["GET", "/_matrix/client/v3/sync"],
    ]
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
    shared_rooms: { networks: [], unchecked: [] },
    user_id: other,
    waiting_rooms: { networks: [], unchecked: [] },
  });
  tokenStaysIn(w, result);
});

test("a token the homeserver refuses is null and not ok", async () => {
  const w = await world({ accepts: "another-token" });
  const result = await check(w);
  assert.deepEqual(result._tag === "Success" && result.success, {
    found: { count: 0, logins: [], unchecked: [] },
    ok: false,
    // The homeserver refuses the token, so which rooms name no receiver could not be read.
    shared_rooms: { networks: [], unchecked: ["whatsapp"] },
    user_id: null,
    waiting_rooms: { networks: [], unchecked: ["whatsapp"] },
  });
  tokenStaysIn(w, result);
});

test("rooms that name no receiver while a network's bridge lists several logins are counted, apart from ok, and never named", async () => {
  const w = await world();
  w.wa.logins.push(
    { id: LOGIN, name: PHONE, state: { state_event: "CONNECTED" } },
    {
      id: "41790000077",
      name: "+41 79 000 00 77",
      state: { state_event: "CONNECTED" },
    }
  );
  await w.keep("personal", LOGIN);
  const result = await check(w);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // The stand-in's two rooms (a direct chat and a group) name no receiver.
  assert.deepEqual(result.success.shared_rooms, {
    networks: [{ logins: 2, network: "whatsapp", rooms: 2 }],
    unchecked: [],
  });
  assert.equal(result.success.ok, true);
  // One login alone, or rooms that each name theirs: nothing to report.
  const split = await world({ receiver: LOGIN });
  split.wa.logins.push(...w.wa.logins);
  const fine = await check(split);
  assert.ok(fine._tag === "Success", JSON.stringify(fine));
  assert.deepEqual(fine.success.shared_rooms, { networks: [], unchecked: [] });
  const text = eventText(w.events);
  for (const kept of [LOGIN, PHONE, "41790000077"]) {
    assert.ok(!text.includes(kept), `${kept} reached a wide event`);
  }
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

/** A world whose bridge has a login no account keeps: what the check would name, phone and all. */
const withFoundLogin = async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  return w;
};

/** Each caller but the command line, as the engine names them: workers, and near misses. */
const OTHERS = ["messages", "connect", "harness", "iii-cli:call-copy", ""];

test("every caller but the command line is refused before the homeserver or a bridge is asked, naming nobody", async () => {
  const w = await withFoundLogin();
  const results = await Promise.all(
    OTHERS.map(async (caller) => await w.run(call(accountCheck, {}), caller))
  );
  assert.deepEqual(
    results.map((result) =>
      result._tag === "Failure" && result.failure instanceof Refused
        ? [result.failure.status, result.failure.reason]
        : JSON.stringify(result)
    ),
    OTHERS.map(() => [
      403,
      "only the command line (iii call) may run the account check",
    ])
  );
  assert.ok(!JSON.stringify(results).includes(PHONE));
  assert.ok(!JSON.stringify(results).includes(LOGIN));
  assert.deepEqual(w.hs.recorded, []);
  assert.deepEqual(w.wa.recorded, []);
  assert.ok(!eventText(w.events).includes(PHONE));
});

test("the command line gets the answer, found logins and all, where another worker in the same world is refused", async () => {
  const w = await withFoundLogin();
  const fromWorker = await w.run(call(accountCheck, {}), "messages");
  assert.ok(fromWorker._tag === "Failure", JSON.stringify(fromWorker));
  const fromCommandLine = await check(w);
  assert.ok(
    fromCommandLine._tag === "Success",
    JSON.stringify(fromCommandLine)
  );
  assert.equal(fromCommandLine.success.ok, true);
  assert.deepEqual(fromCommandLine.success.found.logins, [
    { identity: PHONE, login: LOGIN, network: "whatsapp" },
  ]);
});
