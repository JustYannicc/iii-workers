// A second account of a network while some of its chats name no account: bridgev2 sends into such
// a room from whichever login of the user it finds first (mautrix-go v0.33.0 bridgev2/portal.go
// L672-702), so a second login there could send a message from the wrong number. The sign-in is
// refused, at its first step and again as it is kept, in words the person reads on connect's page;
// a login it made is ended by its id. Forgetting two names of one login, at once, still ends it.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, eventText } from "iii-effect";
import { stateGet, stateKeys } from "iii-effect/state";
import { test, vi } from "vitest";

import { forget, step } from "../src/contracts.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const WHATSAPP = "messages-bridges-whatsapp";
const SECOND = { login: "41790000077", phone: "+41 79 000 00 77" };
const NOT_SPLIT = "This server is not set up for a second WhatsApp number yet.";

const fromConnect = async (
  w: World,
  input: Parameters<typeof call<typeof step.input.Type, unknown, unknown>>[1]
) => {
  const result = await w.run(call(step, input), "connect");
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

/** Waits until the bridge holds `count` waits for what it shows; the newest. */
const heldAtBridge = async (w: World, count = 1) => {
  await vi.waitFor(
    () => {
      assert.equal(w.wa.held().length, count);
    },
    { timeout: 10_000 }
  );
  return w.wa.held().at(-1) ?? "";
};

/** A sign-in started for `account`, its QR shown: its id. */
const started = async (w: World, account: string) => {
  const first = await fromConnect(w, { account, service: WHATSAPP });
  assert.ok("sign_in_id" in first, JSON.stringify(first));
  return first.sign_in_id;
};

/** The sign-in's next step, as connect asks it. */
const stepAgain = async (w: World, account: string, id: string) =>
  await fromConnect(w, { account, service: WHATSAPP, sign_in_id: id });

/** Signs `account` in by its QR code as `login`. */
const signIn = async (
  w: World,
  account: string,
  login = LOGIN,
  name = PHONE
) => {
  const id = await started(w, account);
  await stepAgain(w, account, id);
  w.wa.scan(await heldAtBridge(w), login, name);
  return await stepAgain(w, account, id);
};

/** The logins kept, by key. */
const kept = async (w: World) => {
  const keys = await w.run(
    call(stateKeys, { scope: "messages-bridges-accounts" })
  );
  assert.ok(keys._tag === "Success");
  const pairs = await Promise.all(
    keys.success.keys.toSorted().map(async (key) => {
      const value = await w.run(
        call(stateGet, { key, scope: "messages-bridges-accounts" })
      );
      assert.ok(value._tag === "Success");
      return [key, JSON.stringify(value.success)] as const;
    })
  );
  return Object.fromEntries(pairs);
};

const logoutsAt = (w: World) =>
  w.wa.recorded
    .filter((each) => each.path.startsWith("/logout/"))
    .map((each) => each.path);

/** Words connect shows a refusal in as written only when they say nothing of how it is built. */
const readable = (why: string) => {
  assert.doesNotMatch(why, /bridge|matrix|homeserver|worker|messages-/iu);
  assert.doesNotMatch(why, /\d/u);
};

test("a second number is refused at its first step while some chats name no account, in plain words; no login starts", async () => {
  // The stand-in's own rooms name no receiver: a bridge without split portals.
  const w = await world();
  assert.deepEqual(await signIn(w, "work"), {
    done: { id: LOGIN, name: PHONE },
  });
  const before = await kept(w);
  const asked = w.wa.recorded.length;
  const refused = await fromConnect(w, { account: "home", service: WHATSAPP });
  assert.deepEqual(refused, { refused: { why: NOT_SPLIT } });
  readable(NOT_SPLIT);
  // Only the bridge's list of logins was read: nothing started there, nothing ended.
  assert.deepEqual(
    w.wa.recorded.slice(asked).map((each) => `${each.method} ${each.path}`),
    ["GET /whoami"]
  );
  assert.deepEqual(await kept(w), before);
  assert.ok(!eventText(w.events).includes(LOGIN));
});

test("a login at the bridge nobody keeps counts too: a sign-in beside it is refused while some chats name no account", async () => {
  const w = await world();
  // Scanned, or left by a logout that failed: live at the bridge, kept by no name.
  w.wa.logins.push({
    id: SECOND.login,
    name: SECOND.phone,
    state: { state_event: "CONNECTED" },
  });
  assert.deepEqual(
    await fromConnect(w, { account: "work", service: WHATSAPP }),
    { refused: { why: NOT_SPLIT } }
  );
  assert.ok(!w.wa.recorded.some((each) => each.path.startsWith("/login/")));
});

test("two sign-ins started while the bridge held no login: the first is kept, the second number is refused as it is kept and its login ended", async () => {
  const w = await world();
  const first = await started(w, "work");
  const second = await started(w, "home");
  await stepAgain(w, "work", first);
  w.wa.scan(await heldAtBridge(w), LOGIN, PHONE);
  assert.deepEqual(await stepAgain(w, "work", first), {
    done: { id: LOGIN, name: PHONE },
  });
  await stepAgain(w, "home", second);
  w.wa.scan(await heldAtBridge(w), SECOND.login, SECOND.phone);
  assert.deepEqual(await stepAgain(w, "home", second), {
    refused: { why: NOT_SPLIT },
  });
  assert.deepEqual(logoutsAt(w), [`/logout/${SECOND.login}`]);
  assert.deepEqual(
    w.wa.logins.map((each) => each.id),
    [LOGIN]
  );
  assert.deepEqual(Object.keys(await kept(w)), [`${WHATSAPP}/work`]);
});

test("with split portals, every chat naming its account, a second number signs in and is kept beside the first", async () => {
  const w = await world({ receiver: LOGIN });
  await signIn(w, "work");
  assert.deepEqual(await signIn(w, "home", SECOND.login, SECOND.phone), {
    done: { id: SECOND.login, name: SECOND.phone },
  });
  assert.deepEqual(Object.keys(await kept(w)), [
    `${WHATSAPP}/home`,
    `${WHATSAPP}/work`,
  ]);
});

test("two names of one login forgotten at once: one after the other under the bridge's lock, so the second ends the login", async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  // Kept so by a worker from before done refused a login another name keeps.
  await w.keep("first", LOGIN);
  await w.keep("second", LOGIN);
  // Each take waits until let go: without the lock, the second forget would read that two names
  // keep the login while the first waits at its take, and neither would end it.
  w.holdTakes.on = true;
  const forgetting = w.run(
    Effect.all(
      ["first", "second"].map((account) =>
        call(forget, { account, service: WHATSAPP })
      ),
      { concurrency: "unbounded" }
    ),
    "connect"
  );
  await vi.waitFor(
    () => {
      assert.ok(w.heldSwaps.length > 0);
    },
    { timeout: 10_000 }
  );
  w.holdTakes.on = false;
  w.letSwapsGo();
  const both = await forgetting;
  assert.ok(both._tag === "Success", JSON.stringify(both));
  assert.deepEqual(
    both.success.map((each) => each.forgotten),
    [false, true]
  );
  assert.deepEqual(logoutsAt(w), [`/logout/${LOGIN}`]);
  assert.deepEqual(w.wa.logins, []);
  assert.deepEqual(await kept(w), {});
});

test("forget during a scan cannot leave a second name connected to an ended login", async () => {
  const w = await world({ receiver: LOGIN });
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("work");
  const id = await started(w, "home");
  await stepAgain(w, "home", id);
  w.wa.scan(await heldAtBridge(w), LOGIN, PHONE);
  const removed = await w.run(
    call(forget, { account: "work", service: WHATSAPP }),
    "connect"
  );
  assert.ok(removed._tag === "Success" && removed.success.forgotten);
  const done = await stepAgain(w, "home", id);
  assert.ok("refused" in done);
  assert.deepEqual(await kept(w), {});
  assert.deepEqual(w.wa.logins, []);
});

for (const account of ["work", "home"]) {
  test(`a scan for ${account} cannot take over the old login's unbound chats`, async () => {
    const w = await world();
    await w.keep("work");
    const answer = await signIn(w, account, SECOND.login, SECOND.phone);
    assert.ok("refused" in answer);
    readable(answer.refused.why);
    assert.match(answer.refused.why, /original account/u);
    assert.deepEqual(Object.keys(await kept(w)), [`${WHATSAPP}/work`]);
    assert.deepEqual(logoutsAt(w), [`/logout/${SECOND.login}`]);
  });
}
