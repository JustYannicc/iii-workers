import assert from "node:assert/strict";

import { call, eventText } from "iii-effect";
import { test } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { chats, forget, look, step } from "../../src/contracts.ts";
import { networkOf } from "../../src/networks/index.ts";
import { selfOf } from "../../src/portals.ts";
import { keptAccounts } from "../../src/sign-in-state.ts";
import { GROUP, ROOM, USER } from "../homeserver.ts";
import { BRIDGE_SECRET, world } from "../world.ts";
import type { World } from "../world.ts";
import { qrData, signalBridge } from "./signal-bridge.ts";
import type { Identity } from "./signal-bridge.ts";

const service = "messages-bridges-signal";
const first = {
  id: "11111111-0000-4000-8000-111111111111",
  name: "+12025550111",
  profile: { phone: "+12025550111" },
};
const otherId = "22222222-0000-4000-8000-222222222222";
const second = {
  id: otherId,
  name: otherId,
  profile: { name: "Profile fixture" },
};

const setup = async () => {
  const bridge = signalBridge(BRIDGE_SECRET);
  const w = await world({ secondBridge: bridge.handle });
  const advance = async (input: Omit<typeof step.input.Type, "service">) => {
    const answer = await w.run(call(step, { ...input, service }), "connect");
    assert.ok(answer._tag === "Success", JSON.stringify(answer));
    return answer.success;
  };
  const start = async (account: string) => {
    const before = Date.now();
    const shown = await advance({ account });
    assert.ok("show" in shown && shown.show === "qr");
    assert.equal(shown.data, qrData(1));
    assert.equal(shown.instead, undefined);
    expires(shown.expires_at, before);
    return { account, sign_in_id: shown.sign_in_id };
  };
  const link = async (account: string, identity: Identity) => {
    bridge.next.push(identity);
    return await advance(await start(account));
  };
  return { advance, bridge, link, start, w };
};

const expires = (at: string, before: number) => {
  const shownAt = Date.parse(at) - 45_000;
  assert.ok(before <= shownAt && shownAt <= Date.now());
};

const checkRefusal = (answer: typeof step.output.Type, advice: RegExp) => {
  assert.ok("refused" in answer);
  const { why } = answer.refused;
  assert.ok(
    plain(why, {
      id: service,
      kept: "on_machine",
      name: "Signal",
      worker: "messages-bridges",
    })
  );
  assert.match(why, /Signal/u);
  assert.match(why, advice);
  assert.doesNotMatch(why, /FI\.MAU|\d{3}/u);
};

test("Signal offers QR only, rotates after 45 seconds and keeps the UUID with the phone number", async () => {
  const { advance, bridge, start, w } = await setup();
  const signal = networkOf("signal");
  assert.equal(signal.flow(["phone"], { code: false }), undefined);
  assert.equal(signal.flow(["qr", "phone"], { code: true }), undefined);
  assert.ok(signal.has.has("poll") && signal.has.has("story"));
  checkRefusal(
    await advance({ account: "home", input: { use: "code" } }),
    /no code/u
  );
  assert.equal(bridge.starts(), 0);
  const sign = await start("home");
  bridge.next.push("rotate", first);
  const before = Date.now();
  const refreshed = await advance(sign);
  assert.ok("show" in refreshed && refreshed.show === "qr");
  assert.equal(refreshed.data, qrData(2));
  assert.equal(refreshed.sign_in_id, sign.sign_in_id);
  assert.equal(refreshed.instead, undefined);
  expires(refreshed.expires_at, before);
  assert.deepEqual(await advance(sign), {
    done: { id: first.id, name: first.name },
  });
  assert.ok(w.events.length > 0);
  for (const value of [
    first.id,
    first.name,
    qrData(1),
    qrData(2),
    BRIDGE_SECRET,
  ]) {
    assert.ok(!eventText(w.events).includes(value));
  }
});

test("the twentieth unscanned Signal QR expires without keeping a login", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  const rotate = async (cycle: number): Promise<void> => {
    bridge.next.push("rotate");
    const shown = await advance(sign);
    assert.ok("show" in shown && shown.show === "qr");
    assert.equal(shown.data, qrData(cycle));
    if (cycle < 20) {
      await rotate(cycle + 1);
    }
  };
  await rotate(2);
  bridge.next.push("rotate");
  checkRefusal(await advance(sign), /ran out of time/u);
  const kept = await w.run(keptAccounts);
  assert.ok(kept._tag === "Success");
  assert.deepEqual(kept.success, []);
});

// mautrix-signal v0.2612.0 pkg/connector/login.go:83-137.
for (const [status, code, advice] of [
  [400, "DEVICE_LIMIT_REACHED", /Remove one/u],
  [400, "DEVICE_LINK_RATE_LIMITED", /Wait/u],
  [403, "DEVICE_LINK_CODE_INVALID", /new one/u],
  [
    409,
    "DEVICE_LINK_MISSING_CAPABILITY",
    /server needs an update.*Ask whoever runs it/iu,
  ],
  [400, "DEVICE_LINK_REJECTED", /refused/u],
] as const) {
  test(`Signal explains ${code} in plain words`, async () => {
    const { advance, bridge, start } = await setup();
    bridge.next.push({ status, errcode: `FI.MAU.SIGNAL.${code}` });
    checkRefusal(await advance(await start("home")), advice);
  });
}

// mautrix-signal v0.2612.0 pkg/connector/id.go:30-45 and mautrix-go v0.34.0
// bridgev2/portal.go:4939-4957, event/state.go:248-270. An unsplit group omits the receiver.
const portal = (w: World, room: string, receiver?: string) => {
  const info = w.hs.stateOf(room).find((event) => event.type === "m.bridge");
  assert.ok(info);
  const direct = room === ROOM;
  const id = direct
    ? "33333333-0000-4000-8000-333333333333"
    : Buffer.alloc(32).toString("base64");
  info.content = {
    channel:
      receiver === undefined ? { id } : { id, "fi.mau.receiver": receiver },
    protocol: { displayname: "Signal", id: "signal" },
  };
  if (direct) {
    info.content["com.beeper.room_type"] = "dm";
  }
};

test("two Signal accounts see their own portals, and linking the same UUID again keeps only its original name", async () => {
  const { bridge, link, w } = await setup();
  assert.ok("done" in (await link("home", first)));
  portal(w, ROOM, first.id);
  assert.deepEqual(await link("work", second), {
    done: { id: second.id, name: second.profile.name },
  });
  portal(w, GROUP, second.id);
  checkRefusal(
    await link("again", first),
    /already connected here as home.*Signal.*Linked devices.*remove the older.*this server/iu
  );
  assert.equal(bridge.logins.size, 2);
  const seesOnly = async (identity: Identity, room: string) => {
    const account = `signal:${identity.id}`;
    const result = await w.run(call(chats, { account }));
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success.chats.map((chat) => chat.id),
      [room]
    );
    assert.ok(selfOf(USER, account)(`@signal_${identity.id}:example.org`));
  };
  await seesOnly(first, ROOM);
  await seesOnly(second, GROUP);
  portal(w, GROUP);
  const listed = await w.run(call(chats, {}));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(
    listed.success.chats.map((chat) => chat.id),
    [ROOM]
  );
  const removed = await w.run(
    call(forget, { account: "home", service }),
    "connect"
  );
  assert.ok(removed._tag === "Success" && removed.success.forgotten);
  assert.deepEqual([...bridge.logins.keys()], [second.id]);
  for (const value of [first.id, first.name, second.id, second.profile.name]) {
    assert.ok(!eventText(w.events).includes(value));
  }
});

test("an unsplit group blocks a second Signal account before starting and after scanning", async () => {
  const { advance, bridge, link, start, w } = await setup();
  assert.ok("done" in (await link("home", first)));
  const pending = await start("work");
  portal(w, GROUP);
  bridge.next.push(second);
  checkRefusal(await advance(pending), /account/u);
  assert.deepEqual([...bridge.logins.keys()], [first.id]);
  checkRefusal(await advance({ account: "work" }), /account/u);
  assert.equal(bridge.starts(), 2);
});

test("Signal checks the group receiver on every look even while both logins stay connected", async () => {
  const { link, w } = await setup();
  assert.ok("done" in (await link("home", first)));
  assert.ok("done" in (await link("work", second)));
  const read = async () => {
    const result = await w.run(call(look, {}));
    assert.ok(result._tag === "Success");
    return result.success.raised;
  };
  const receive = async (receiver?: string) => {
    portal(w, GROUP, receiver);
    w.hs.arriveAt(Date.now(), GROUP, USER, {
      body: "fixture",
      msgtype: "m.text",
    });
    return await read();
  };
  assert.equal(await read(), 0);
  assert.equal(await receive(first.id), 1);
  assert.equal(await receive(second.id), 1);
  assert.equal(await receive(), 0);
  assert.deepEqual(
    w.handed.map((event) => event.account),
    [`signal:${first.id}`, `signal:${second.id}`]
  );
  assert.ok(!eventText(w.events).includes(first.id));
  assert.ok(!eventText(w.events).includes(second.id));
});
